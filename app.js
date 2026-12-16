
(() => {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const roomName = params.get("room");
  const $ = (selector) => document.querySelector(selector);

  const titleElement = $("#streamTitle");
  const hostNameElement = $("#hostName");
  const coinBalance = $("#coinBalance");
  const giftList = $("#giftList") || $("#gifts");
  const giftMessage = $("#giftMessage");
  const chatForm = $("#chatForm");
  const chatInput = $("#chatInput") || $('input[name="message"]');
  const chatList = $("#chatMessages") || $("#messages") || $("#chat");

  let liveRoom = null;
  let viewerAudioMuted = true;
  let chatTimer = null;
  let heartbeatTimer = null;
  let giftTimer = null;
  let lastMessageId = null;
  let firstChatLoad = true;
  let isHost = false;
  let hostTracks = [];
  let hostFacingMode = "user";
  let hostBusy = false;
  let streamEnded = false;

  let giftAnimationLayer = null;
  let giftAnimationQueue = [];
  let giftAnimationPlaying = false;
  let lastGiftPollAt = new Date(Date.now() - 15000).toISOString();
  let giftPollBusy = false;
  const seenGiftEvents = new Set();

  function showMessage(message) {
    if (giftMessage) {
      giftMessage.textContent = message;
    } else {
      console.log(message);
    }
  }

  const SUPABASE_URL =
    "https://cdyuxiicllnfrwssigsr.supabase.co";

  const SUPABASE_KEY =
    "sb_publishable_VuAtnZ0pGWc4BOsYTLBfeA_1Mb86lw0";

  const authClient = window.supabase?.createClient
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

  async function api(url, options = {}) {
    const headers = {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    };

    if (
      url === "/api/account/wallet" ||
      url === "/api/gifts/send"
    ) {
      if (!authClient) {
        throw new Error("Не удалось подключить сервис аккаунта.");
      }

      const { data: sessionData, error: sessionError } =
        await authClient.auth.getSession();

      const accessToken = sessionData?.session?.access_token;

      if (sessionError || !accessToken) {
        throw new Error(
          "Войди в аккаунт, чтобы отправлять подарки за монеты."
        );
      }

      headers.Authorization = "Bearer " + accessToken;
    }

    const response = await fetch(url, {
      credentials: "same-origin",
      ...options,
      headers
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || `Ошибка сервера: ${response.status}`
      );
    }

    return data;
  }

  async function loadLiveKit() {
    if (window.LivekitClient || window.LiveKit) {
      return window.LivekitClient || window.LiveKit;
    }

    await new Promise((resolve, reject) => {
      const script = document.createElement("script");

      script.src =
        "https://cdn.jsdelivr.net/npm/livekit-client/dist/livekit-client.umd.min.js";

      script.onload = resolve;
      script.onerror = () =>
        reject(new Error("Не удалось загрузить LiveKit"));

      document.head.appendChild(script);
    });

    const sdk = window.LivekitClient || window.LiveKit;

    if (!sdk || !sdk.Room) {
      throw new Error("Библиотека LiveKit недоступна");
    }

    return sdk;
  }

  function getVideoContainer() {
    return (
      $("#videoContainer") ||
      $("#liveVideo") ||
      $("#videoPlayer") ||
      $(".video-container") ||
      $("video")?.parentElement
    );
  }

  function attachTrack(track) {
    const container = getVideoContainer();
    if (!container || !track) return;

    const element = track.attach();

    element.autoplay = true;
    element.playsInline = true;

    if (track.kind === "video") {
      element.style.width = "100%";
      element.style.height = "100%";
      element.style.objectFit = "cover";
      element.style.display = "block";

      if (isHost) element.muted = true;
    }

    if (track.kind === "audio") {
      element.style.display = "none";
      element.muted = isHost || viewerAudioMuted;
    }

    container.appendChild(element);

    // Всегда помещаем подарки поверх видеопотока.
    if (giftAnimationLayer) {
      container.appendChild(giftAnimationLayer);
    }
  }

  // ==========================================
  // ПОЛНОЭКРАННАЯ СИСТЕМА ПОДАРКОВ
  // ==========================================

  function setupGiftAnimationLayer() {
    const container = getVideoContainer();
    if (!container) return null;

    if (
      giftAnimationLayer &&
      giftAnimationLayer.isConnected &&
      giftAnimationLayer.parentElement === container
    ) {
      return giftAnimationLayer;
    }

    const styleId = "liveGiftAnimationStyles";

    if (!document.getElementById(styleId)) {
      const style = document.createElement("style");
      style.id = styleId;

      style.textContent = `
        .live-gift-animation-layer {
          position: absolute;
          inset: 0;
          z-index: 100;
          overflow: hidden;
          pointer-events: none;
          contain: layout paint;
        }

        .live-gift-screen {
          position: absolute;
          inset: 0;
          z-index: 100;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-direction: column;
          overflow: hidden;
          background:
            radial-gradient(
              ellipse at center,
              rgba(255,170,30,.34),
              rgba(0,0,0,.22) 45%,
              transparent 85%
            );
          animation: giftScreenIn 5s ease forwards;
        }

        .live-gift-screen.rare {
          background:
            radial-gradient(
              ellipse at center,
              rgba(255,30,120,.48),
              rgba(50,0,55,.28) 55%,
              transparent 90%
            );
        }

        .live-gift-screen.epic {
          background:
            radial-gradient(
              ellipse at center,
              rgba(255,195,40,.58),
              rgba(130,30,150,.35) 55%,
              transparent 95%
            );
        }

        .live-gift-screen.legendary {
          background:
            radial-gradient(
              ellipse at center,
              rgba(255,220,80,.7),
              rgba(255,70,30,.3) 45%,
              rgba(50,0,70,.25) 75%,
              transparent 100%
            );
        }

        .live-gift-flash {
          position: absolute;
          inset: 0;
          background: white;
          opacity: 0;
          animation: giftFlash .8s ease-out;
        }

        .live-gift-main {
          position: relative;
          z-index: 3;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          width: 100%;
          padding: 15px;
          box-sizing: border-box;
          text-align: center;
          animation: giftMainIn 1s cubic-bezier(.16,1,.3,1);
        }

        .live-gift-big {
          font-size: clamp(100px, 28vw, 220px);
          line-height: 1.1;
          filter: drop-shadow(0 0 25px rgba(255,190,40,.85));
          animation: giftFloat 2s ease-in-out infinite alternate;
        }

        .live-gift-screen.rare .live-gift-big {
          filter: drop-shadow(0 0 40px #ff267d);
        }

        .live-gift-screen.epic .live-gift-big {
          filter:
            drop-shadow(0 0 25px #ffe58a)
            drop-shadow(0 0 55px #ff9b18);
        }

        .live-gift-screen.legendary .live-gift-big {
          filter:
            drop-shadow(0 0 30px #fff)
            drop-shadow(0 0 65px #ffb51c);
          animation: giftFloat 1.2s ease-in-out infinite alternate;
        }

        .live-gift-sender {
          margin-top: 15px;
          padding: 10px 20px;
          max-width: 85%;
          border: 1px solid rgba(255,255,255,.4);
          border-radius: 30px;
          color: white;
          background: rgba(0,0,0,.72);
          font-size: clamp(15px,4vw,22px);
          font-weight: 900;
          text-shadow: 0 2px 8px #000;
        }

        .live-gift-name {
          margin-top: 12px;
          color: #fff;
          font-size: clamp(23px,6vw,38px);
          font-weight: 1000;
          text-shadow:
            0 0 10px #ffb52e,
            0 3px 12px #000;
        }

        .live-gift-screen.legendary .live-gift-name {
          color: #ffe9a0;
          text-shadow:
            0 0 15px #fff,
            0 0 30px #ffb51c;
        }

        .live-gift-quantity {
          margin-top: 8px;
          color: #ffe6a0;
          font-size: 22px;
          font-weight: 900;
          text-shadow: 0 2px 8px #000;
        }

        .live-gift-particle {
          position: absolute;
          z-index: 2;
          left: var(--x);
          top: var(--y);
          font-size: var(--size);
          opacity: 0;
          animation:
            giftParticle var(--duration) ease-out forwards;
          animation-delay: var(--delay);
        }

        .live-gift-ring {
          position: absolute;
          z-index: 1;
          width: min(75vw,430px);
          aspect-ratio: 1;
          border: 3px solid rgba(255,220,120,.7);
          border-radius: 50%;
          box-shadow: 0 0 35px rgba(255,190,30,.6);
          animation: giftRing 2.4s ease-out infinite;
        }

        .live-gift-screen.rare .live-gift-ring {
          border-color: rgba(255,70,160,.8);
          box-shadow: 0 0 45px #ff267d;
        }

        .live-gift-screen.epic .live-gift-ring,
        .live-gift-screen.legendary .live-gift-ring {
          border-color: #ffe18b;
          box-shadow: 0 0 65px #ffb51c;
        }

        @keyframes giftScreenIn {
          0% { opacity: 0; }
          12% { opacity: 1; }
          78% { opacity: 1; }
          100% { opacity: 0; }
        }

        @keyframes giftFlash {
          0% { opacity: .9; }
          100% { opacity: 0; }
        }

        @keyframes giftMainIn {
          0% {
            opacity: 0;
            transform: scale(.25) translateY(60px);
          }
          65% {
            opacity: 1;
            transform: scale(1.12);
          }
          100% {
            transform: scale(1);
          }
        }

        @keyframes giftFloat {
          from {
            transform: translateY(8px) rotate(-4deg);
          }
          to {
            transform: translateY(-12px) rotate(4deg);
          }
        }

        @keyframes giftRing {
          0% {
            opacity: 0;
            transform: scale(.45);
          }
          40% { opacity: .8; }
          100% {
            opacity: 0;
            transform: scale(1.6);
          }
        }

        @keyframes giftParticle {
          0% {
            opacity: 0;
            transform: translateY(30px) scale(.3) rotate(0);
          }
          20% { opacity: 1; }
          100% {
            opacity: 0;
            transform: translateY(-220px) scale(1.5) rotate(180deg);
          }
        }

        @media (max-width:480px) {
          .live-gift-big {
            font-size: clamp(95px,30vw,170px);
          }

          .live-gift-sender {
            font-size: 15px;
          }

          .live-gift-name {
            font-size: 25px;
          }
        }

        @media (prefers-reduced-motion:reduce) {
          .live-gift-screen,
          .live-gift-big,
          .live-gift-ring {
            animation-duration: 1s;
          }
        }
      `;

      document.head.appendChild(style);
    }

    if (window.getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }

    giftAnimationLayer = document.createElement("div");
    giftAnimationLayer.className = "live-gift-animation-layer";
    giftAnimationLayer.setAttribute("aria-hidden", "true");

    container.appendChild(giftAnimationLayer);

    return giftAnimationLayer;
  }

  function showGiftAnimation(event) {
    if (!event) return;

    giftAnimationQueue.push(event);

    if (giftAnimationQueue.length > 30) {
      giftAnimationQueue = giftAnimationQueue.slice(-30);
    }

    playNextGiftAnimation();
  }

  function playNextGiftAnimation() {
    if (giftAnimationPlaying || !giftAnimationQueue.length) return;

    const layer = setupGiftAnimationLayer();
    if (!layer) return;

    giftAnimationPlaying = true;

    const event = giftAnimationQueue.shift();
    const gift = event.gift || {};

    const emoji = gift.emoji || event.emoji || "🎁";

    const giftName =
      gift.name || event.giftName || event.name || "Подарок";

    const senderName =
      event.senderName || event.sender_name || "Гость";

    const quantity = Math.max(1, Number(event.quantity) || 1);

    const price = Number(
      gift.price ||
      event.price ||
      event.gift_price ||
      event.giftPrice ||
      0
    );

    let level = "";
    let duration = 5100;

    if (price >= 5000) {
      level = "legendary";
      duration = 7500;
    } else if (price >= 1000) {
      level = "epic";
      duration = 6500;
    } else if (price >= 100) {
      level = "rare";
      duration = 5500;
    }

    const screen = document.createElement("div");
    screen.className = "live-gift-screen " + level;

    const flash = document.createElement("div");
    flash.className = "live-gift-flash";

    const ring = document.createElement("div");
    ring.className = "live-gift-ring";

    const main = document.createElement("div");
    main.className = "live-gift-main";

    const big = document.createElement("div");
    big.className = "live-gift-big";
    big.textContent = emoji;

    const sender = document.createElement("div");
    sender.className = "live-gift-sender";
    sender.textContent = senderName + " отправил(а) подарок";

    const name = document.createElement("div");
    name.className = "live-gift-name";
    name.textContent = giftName;

    main.append(big, sender, name);

    if (quantity > 1) {
      const count = document.createElement("div");
      count.className = "live-gift-quantity";
      count.textContent = "×" + quantity;
      main.appendChild(count);
    }

    screen.append(flash, ring, main);

    const particles = level === "legendary"
      ? ["✨", "⭐", "💫", "🌟", "💖", "👑", "💎"]
      : ["✨", "⭐", "💫", "🌟", "💖", "🎉"];

    const particleCount = level === "legendary" ? 35 : 20;

    for (let i = 0; i < particleCount; i++) {
      const particle = document.createElement("div");

      particle.className = "live-gift-particle";

      particle.textContent =
        particles[Math.floor(Math.random() * particles.length)];

      particle.style.setProperty("--x", Math.random() * 100 + "%");
      particle.style.setProperty(
        "--y",
        (35 + Math.random() * 65) + "%"
      );
      particle.style.setProperty(
        "--size",
        (16 + Math.random() * 30) + "px"
      );
      particle.style.setProperty(
        "--duration",
        (2 + Math.random() * 2) + "s"
      );
      particle.style.setProperty(
        "--delay",
        Math.random() * 1 + "s"
      );

      screen.appendChild(particle);
    }

    layer.replaceChildren(screen);

    window.setTimeout(() => {
      screen.remove();
      giftAnimationPlaying = false;
      playNextGiftAnimation();
    }, duration);
  }

  // ==========================================
  // ПОЛУЧЕНИЕ СОБЫТИЙ ПОДАРКОВ
  // ==========================================

  async function loadGiftEvents() {
    if (!roomName || streamEnded || giftPollBusy) return;

    giftPollBusy = true;

    const pollStartedAt = new Date().toISOString();

    try {
      const query = new URLSearchParams({
        roomName,
        since: lastGiftPollAt
      });

      const data = await api(
        "/api/gifts/events?" + query.toString()
      );

      const events = Array.isArray(data)
        ? data
        : Array.isArray(data.events)
          ? data.events
          : [];

      events.forEach((event) => {
        const eventKey = event.id != null
          ? String(event.id)
          : [
              event.created_at || "",
              event.sender_id || "",
              event.gift_id || event.gift?.id || "",
              event.quantity || 1
            ].join(":");

        if (seenGiftEvents.has(eventKey)) return;

        seenGiftEvents.add(eventKey);

        showGiftAnimation(event);
      });

      if (seenGiftEvents.size > 500) {
        const recentKeys = Array.from(seenGiftEvents).slice(-250);

        seenGiftEvents.clear();

        recentKeys.forEach((key) => seenGiftEvents.add(key));
      }

      lastGiftPollAt = pollStartedAt;

    } catch (error) {
      console.warn(
        "Не удалось загрузить события подарков:",
        error.message
      );
    } finally {
      giftPollBusy = false;
    }
  }

  function startGiftEvents() {
    clearInterval(giftTimer);

    setupGiftAnimationLayer();
    loadGiftEvents();

    giftTimer = setInterval(loadGiftEvents, 2500);
  }

  // ==========================================
  // ЗВУК
  // ==========================================

  function setupSoundToggle() {
    const button = $("#soundToggle");
    if (!button) return;

    function updateButton() {
      button.textContent = viewerAudioMuted ? "🔇" : "🔊";

      button.setAttribute(
        "aria-label",
        viewerAudioMuted ? "Включить звук" : "Выключить звук"
      );

      button.title = viewerAudioMuted
        ? "Включить звук"
        : "Выключить звук";

      button.setAttribute(
        "aria-pressed",
        viewerAudioMuted ? "false" : "true"
      );
    }

    button.addEventListener("click", async () => {
      if (isHost) return;

      viewerAudioMuted = !viewerAudioMuted;

      const container = getVideoContainer();

      const audioElements = container
        ? container.querySelectorAll("audio")
        : [];

      audioElements.forEach((audio) => {
        audio.muted = viewerAudioMuted;

        if (!viewerAudioMuted) {
          const playback = audio.play();

          if (playback && typeof playback.catch === "function") {
            playback.catch(() => {});
          }
        }
      });

      updateButton();
    });

    updateButton();
  }

  // ==========================================
  // ИНФОРМАЦИЯ ОБ ЭФИРЕ
  // ==========================================

  async function loadStreamInfo() {
    const data = await api("/api/streams");

    const streams = Array.isArray(data)
      ? data
      : data.streams || [];

    const stream = streams.find(
      (item) =>
        item.room_name === roomName &&
        item.status === "live"
    );

    if (!stream) {
      if (titleElement) {
        titleElement.textContent = "Эфир не найден или завершён";
      }

      return false;
    }

    if (titleElement) {
      titleElement.textContent = stream.title || "Прямой эфир";
    }

    if (hostNameElement) {
      hostNameElement.textContent = stream.host_name || "Ведущий";
    }

    return true;
  }

  async function sendHostHeartbeat() {
    if (!isHost || !roomName || streamEnded) return;

    try {
      await api("/api/streams/heartbeat", {
        method: "POST",
        body: JSON.stringify({ roomName })
      });
    } catch (error) {
      console.warn("Heartbeat:", error.message);
    }
  }

  function startHostHeartbeat() {
    clearInterval(heartbeatTimer);

    sendHostHeartbeat();

    heartbeatTimer = setInterval(sendHostHeartbeat, 15000);
  }

  // ==========================================
  // ИНТЕРФЕЙС ВЕДУЩЕГО
  // ==========================================

  function setupHostInterface() {
    if ($("#hostLiveControls")) return;

    document.body.classList.add("host-broadcast-mode");

    const style = document.createElement("style");

    style.textContent = `
      body.host-broadcast-mode {
        margin: 0;
        background: #080808;
      }

      body.host-broadcast-mode #videoContainer,
      body.host-broadcast-mode #liveVideo,
      body.host-broadcast-mode #videoPlayer,
      body.host-broadcast-mode .video-container {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        max-width: none;
        margin: 0;
        padding: 0;
        background: #080808;
        z-index: 1;
      }

      body.host-broadcast-mode video {
        width: 100%;
        height: 100%;
        object-fit: cover !important;
      }

      #hostLiveControls {
        position: fixed;
        z-index: 9999;
        left: 12px;
        right: 12px;
        bottom: calc(14px + env(safe-area-inset-bottom, 0px));
        display: flex;
        justify-content: center;
        flex-wrap: wrap;
        gap: 8px;
      }

      #hostLiveControls button {
        min-height: 44px;
        padding: 11px 15px;
        border: 0;
        border-radius: 10px;
        background: #e21b2d;
        color: white;
        font-weight: 700;
        cursor: pointer;
      }

      #hostLiveControls .secondary {
        background: #303030;
      }
    `;

    document.head.appendChild(style);

    const controls = document.createElement("div");
    controls.id = "hostLiveControls";

    const switchButton = document.createElement("button");

    switchButton.type = "button";
    switchButton.className = "secondary";
    switchButton.textContent = "Переключить камеру";

    switchButton.addEventListener("click", switchHostCamera);

    const stopButton = document.createElement("button");

    stopButton.type = "button";
    stopButton.textContent = "Завершить эфир";

    stopButton.addEventListener("click", stopHostStream);

    controls.append(switchButton, stopButton);

    document.body.appendChild(controls);
  }

  // ==========================================
  // КАМЕРА
  // ==========================================

  async function createCameraTrack(sdk, facingMode) {
    const tracks = await sdk.createLocalTracks({
      audio: false,
      video: {
        facingMode,
        resolution: { width: 1280, height: 720 }
      }
    });

    const track = tracks.find(
      (item) => item.kind === "video"
    );

    if (!track) {
      tracks.forEach((item) => item.stop());

      throw new Error("Не удалось включить камеру");
    }

    const capabilities =
      track.mediaStreamTrack?.getCapabilities?.();

    if (capabilities?.zoom) {
      try {
        await track.mediaStreamTrack.applyConstraints({
          advanced: [
            { zoom: capabilities.zoom.min ?? 1 }
          ]
        });
      } catch (_) {}
    }

    return track;
  }

  async function publishHostTracks(sdk) {
    const tracks = await sdk.createLocalTracks({
      audio: true,
      video: {
        facingMode: hostFacingMode,
        resolution: { width: 1280, height: 720 }
      }
    });

    try {
      for (const track of tracks) {
        if (track.kind === "video") {
          const capabilities =
            track.mediaStreamTrack?.getCapabilities?.();

          if (capabilities?.zoom) {
            try {
              await track.mediaStreamTrack.applyConstraints({
                advanced: [
                  { zoom: capabilities.zoom.min ?? 1 }
                ]
              });
            } catch (_) {}
          }
        }

        await liveRoom.localParticipant.publishTrack(track);

        hostTracks.push(track);

        if (track.kind === "video") {
          attachTrack(track);
        }
      }
    } catch (error) {
      tracks.forEach((track) => {
        try {
          track.stop();
        } catch (_) {}
      });

      throw error;
    }
  }

  async function switchHostCamera() {
    if (!liveRoom || !isHost || hostBusy || streamEnded) return;

    hostBusy = true;

    try {
      const sdk = await loadLiveKit();

      const nextMode =
        hostFacingMode === "user"
          ? "environment"
          : "user";

      const newTrack = await createCameraTrack(sdk, nextMode);

      const oldTracks = hostTracks.filter(
        (track) => track.kind === "video"
      );

      for (const track of oldTracks) {
        try {
          await liveRoom.localParticipant.unpublishTrack(track);

          track.detach().forEach(
            (element) => element.remove()
          );

          track.stop();
        } catch (_) {}
      }

      hostTracks = hostTracks.filter(
        (track) => track.kind !== "video"
      );

      await liveRoom.localParticipant.publishTrack(newTrack);

      hostTracks.push(newTrack);

      hostFacingMode = nextMode;

      attachTrack(newTrack);

      showMessage("Камера переключена.");

    } catch (error) {
      showMessage(
        "Не удалось переключить камеру: " + error.message
      );
    } finally {
      hostBusy = false;
    }
  }

  // ==========================================
  // ОТКЛЮЧЕНИЕ ЭФИРА
  // ==========================================

  async function disconnectLiveRoom() {
    const room = liveRoom;
    liveRoom = null;

    if (room) {
      try {
        await room.localParticipant.setCameraEnabled(false);
      } catch (_) {}

      try {
        await room.localParticipant.setMicrophoneEnabled(false);
      } catch (_) {}

      try {
        await room.disconnect();
      } catch (_) {}
    }

    hostTracks.forEach((track) => {
      try {
        track.detach().forEach(
          (element) => element.remove()
        );

        track.stop();
      } catch (_) {}
    });

    hostTracks = [];
  }

  async function stopHostStream() {
    if (!isHost || hostBusy || streamEnded) return;

    if (!window.confirm(
      "Завершить эфир и отключить камеру и микрофон?"
    )) {
      return;
    }

    hostBusy = true;

    const controls = $("#hostLiveControls");
    const buttons = controls?.querySelectorAll("button");

    buttons?.forEach((button) => {
      button.disabled = true;
    });

    showMessage("Завершение эфира...");

    try {
      await disconnectLiveRoom();

      await api("/api/streams/stop", {
        method: "POST",
        body: JSON.stringify({ roomName })
      });

      streamEnded = true;

      clearInterval(chatTimer);
      clearInterval(heartbeatTimer);
      clearInterval(giftTimer);

      window.location.replace("/");

    } catch (error) {
      showMessage(
        "Не удалось подтвердить завершение эфира: " +
        error.message
      );

      window.setTimeout(() => {
        window.location.replace("/");
      }, 1800);

    } finally {
      hostBusy = false;
    }
  }

  // ==========================================
  // СОБЫТИЯ LIVEKIT
  // ==========================================

  function setupViewerRoomEvents(sdk) {
    liveRoom.on(sdk.RoomEvent.TrackSubscribed, (track) => {
      attachTrack(track);
    });

    liveRoom.on(sdk.RoomEvent.TrackUnsubscribed, (track) => {
      track.detach().forEach(
        (element) => element.remove()
      );
    });

    liveRoom.on(sdk.RoomEvent.Disconnected, () => {
      if (!streamEnded) {
        showMessage("Соединение с эфиром потеряно.");
      }
    });
  }

  async function connectLive() {
    if (!roomName) {
      if (titleElement) {
        titleElement.textContent =
          "В ссылке отсутствует номер эфира";
      }

      return;
    }

    const isActive = await loadStreamInfo();

    if (!isActive) return;

    const sdk = await loadLiveKit();

    const tokenData = await api(
      "/api/livekit/token?roomName=" +
      encodeURIComponent(roomName)
    );

    const liveKitUrl =
      tokenData.url ||
      tokenData.serverUrl ||
      tokenData.livekitUrl;

    if (!tokenData.token || !liveKitUrl) {
      throw new Error("Сервер не вернул данные LiveKit.");
    }

    isHost = tokenData.isHost === true;

    const soundButton = $("#soundToggle");

    if (soundButton && isHost) {
      soundButton.style.display = "none";
    }

    liveRoom = new sdk.Room();

    setupViewerRoomEvents(sdk);

    await liveRoom.connect(liveKitUrl, tokenData.token);

    setupGiftAnimationLayer();

    startGiftEvents();

    if (isHost) {
      setupHostInterface();

      await publishHostTracks(sdk);

      startHostHeartbeat();

    } else {
      for (
        const participant of liveRoom.remoteParticipants.values()
      ) {
        for (
          const publication of participant.trackPublications.values()
        ) {
          if (publication.track) {
            attachTrack(publication.track);
          }
        }
      }
    }
  }

  // ==========================================
  // ЧАТ
  // ==========================================

  function addChatMessage(item) {
    if (!chatList) return;

    const row = document.createElement("div");
    row.className = "chat-message";

    const name = document.createElement("strong");
    name.textContent = item.participant_name || "Гость";

    const message = document.createElement("span");
    message.textContent = " " + (item.message || "");

    row.append(name, message);

    chatList.appendChild(row);

    while (chatList.children.length > 100) {
      chatList.firstElementChild.remove();
    }

    chatList.scrollTop = chatList.scrollHeight;
  }

  async function loadChat() {
    if (!roomName || !chatList || streamEnded) return;

    try {
      const data = await api(
        "/api/chat?roomName=" +
        encodeURIComponent(roomName)
      );

      const messages = Array.isArray(data)
        ? data
        : data.messages || [];

      if (firstChatLoad) {
        chatList.replaceChildren();

        messages.forEach(addChatMessage);

        firstChatLoad = false;

      } else {
        const newMessages = messages.filter(
          (item) =>
            lastMessageId === null ||
            Number(item.id) > Number(lastMessageId)
        );

        newMessages.forEach(addChatMessage);
      }

      if (messages.length) {
        lastMessageId =
          messages[messages.length - 1].id;
      }

    } catch (error) {
      console.error("Ошибка загрузки чата:", error);
    }
  }

  if (chatForm) {
    chatForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      const message = chatInput?.value.trim();

      if (!message || !roomName || streamEnded) return;

      try {
        await api("/api/chat", {
          method: "POST",
          body: JSON.stringify({
            roomName,
            participantName: "Гость",
            message
          })
        });

        chatInput.value = "";

        await loadChat();

      } catch (error) {
        showMessage(error.message);
      }
    });
  }

  // ==========================================
  // БАЛАНС И МОНЕТЫ
  // ==========================================

  async function loadWallet() {
    if (!coinBalance) return;

    try {
      const data = await api("/api/account/wallet");

      coinBalance.textContent =
        Number(data.balance ?? 0).toLocaleString("ru-RU");

    } catch (error) {
      console.error("Ошибка загрузки баланса:", error);

      coinBalance.textContent = "—";
    }
  }

  // ==========================================
  // СПИСОК ПОДАРКОВ
  // ==========================================

  async function loadGifts() {
    if (!giftList) return;

    try {
      const data = await api("/api/gifts");

      const gifts = Array.isArray(data)
        ? data
        : data.gifts || [];

      giftList.replaceChildren();

      gifts.forEach((gift) => {
        const button = document.createElement("button");

        button.type = "button";
        button.className = "gift-item";

        button.textContent =
          `${gift.emoji || "🎁"} ${gift.name} — ${gift.price} монет`;

        button.addEventListener("click", () => {
          sendGift(gift.id, button);
        });

        giftList.appendChild(button);
      });

    } catch (error) {
      showMessage(
        "Ошибка загрузки подарков: " + error.message
      );
    }
  }

  // ==========================================
  // ОТПРАВКА ПОДАРКА
  // ==========================================

  async function sendGift(giftId, button) {
    if (!roomName || streamEnded) return;

    if (button) button.disabled = true;

    try {
      const data = await api("/api/gifts/send", {
        method: "POST",
        body: JSON.stringify({
          roomName,
          giftId
        })
      });

      if (coinBalance && data.balance !== undefined) {
        coinBalance.textContent =
          Number(data.balance).toLocaleString("ru-RU");
      }

      showMessage(
        `${data.emoji || "🎁"} Подарок «${data.gift || "Подарок"}» отправлен!`
      );

    } catch (error) {
      showMessage(error.message);

    } finally {
      if (button) button.disabled = false;
    }
  }

  // ==========================================
  // ЗАПУСК
  // ==========================================

  async function init() {
    try {
      await connectLive();

    } catch (error) {
      console.error("Ошибка подключения к эфиру:", error);

      if (titleElement) {
        titleElement.textContent =
          "Ошибка подключения: " + error.message;
      }

      if (isHost && liveRoom) {
        await disconnectLiveRoom();

        try {
          await api("/api/streams/stop", {
            method: "POST",
            body: JSON.stringify({ roomName })
          });
        } catch (stopError) {
          console.error(
            "Не удалось закрыть эфир:",
            stopError
          );
        }
      }
    }

    await Promise.all([
      loadChat(),
      loadWallet(),
      loadGifts()
    ]);

    chatTimer = setInterval(loadChat, 3000);
  }

  // ==========================================
  // ОЧИСТКА ПРИ ВЫХОДЕ
  // ==========================================

  window.addEventListener("beforeunload", () => {
    clearInterval(chatTimer);
    clearInterval(heartbeatTimer);
    clearInterval(giftTimer);

    giftAnimationQueue = [];

    if (liveRoom) {
      liveRoom.disconnect();
    }

    hostTracks.forEach((track) => {
      try {
        track.stop();
      } catch (_) {}
    });
  });

  setupSoundToggle();

  init();

})();
