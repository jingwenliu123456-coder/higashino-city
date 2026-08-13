/**
 * 东野市 · 叙事漫游引擎
 * Three.js + 程序化场景 + 证物/联动/跨区传送
 */
(function () {
  "use strict";

  function fatal(msg) {
    const el = document.getElementById("start-screen");
    if (el) {
      el.innerHTML =
        '<div class="brand">加载失败</div><p class="memo" style="opacity:0.85">' +
        msg +
        "</p><p class=\"keys\">请用本地服务打开：在项目目录运行<br>python3 -m http.server 8766<br>然后访问 http://127.0.0.1:8766/</p>";
      el.classList.remove("hide");
    } else {
      document.body.innerHTML = "<p style='color:#fff;padding:2rem'>" + msg + "</p>";
    }
    console.error(msg);
  }

  if (typeof THREE === "undefined") {
    fatal("Three.js 未加载（CDN 被拦截或本地 vendor 缺失）。");
    return;
  }

  const U = window.HIGASHINO_UNIVERSE;
  if (!U) {
    fatal("未加载宇宙数据 data/universe.js");
    return;
  }

  // ---------- 状态 ----------
  const state = {
    sceneId: "hub-shop",
    inventory: [],
    visited: new Set(["hub-shop"]),
    unlocked: new Set(["hub-shop"]),
    reading: null,
    gazeTarget: null,
    gazeTime: 0,
    transitioning: false,
    pointerLocked: false,
    clock: 0,
  };

  // 解锁枢纽连接的所有入口场景
  U.scenes.forEach((s) => {
    if (s.connections.includes("hub-shop") || s.id === "hub-shop") {
      state.unlocked.add(s.id);
    }
  });
  // 默认解锁各区入口
  [
    "hub-warehouse",
    "osaka-abandoned",
    "galileo-apartment",
    "ningyocho-street",
    "mask-lobby",
    "youth-classroom",
    "dark-hospital",
    "fantasy-tree",
    "fragments-corridor",
    "archive-hall",
    "fringe-edge",
  ].forEach((id) => state.unlocked.add(id));

  const sceneMap = Object.fromEntries(U.scenes.map((s) => [s.id, s]));

  // ---------- DOM ----------
  const hud = {
    title: document.getElementById("hud-title"),
    book: document.getElementById("hud-book"),
    hint: document.getElementById("hud-hint"),
    inv: document.getElementById("hud-inv"),
    cross: document.getElementById("crosshair"),
    letter: document.getElementById("letter-panel"),
    letterBody: document.getElementById("letter-body"),
    letterClose: document.getElementById("letter-close"),
    map: document.getElementById("map-panel"),
    mapList: document.getElementById("map-list"),
    mapClose: document.getElementById("map-close"),
    toast: document.getElementById("toast"),
    start: document.getElementById("start-screen"),
    startBtn: document.getElementById("start-btn"),
    stats: document.getElementById("hud-stats"),
  };

  // ---------- Three.js 核心 ----------
  const canvas = document.getElementById("c");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  if ("outputColorSpace" in renderer && THREE.SRGBColorSpace) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }

  const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 200);
  camera.position.set(0, 1.6, 5);

  let world = new THREE.Scene();
  let colliders = [];
  let interactables = [];
  let portals = [];
  let ambientLights = [];

  // 移动
  const keys = {};
  const velocity = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, "YXZ");
  let yaw = 0;
  let pitch = 0;

  // ---------- 程序纹理 ----------
  function makeWoodTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#6b4423";
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = `rgba(${80 + Math.random() * 40},${40 + Math.random() * 30},20,0.35)`;
      g.beginPath();
      g.moveTo(0, Math.random() * 256);
      g.bezierCurveTo(64, Math.random() * 256, 192, Math.random() * 256, 256, Math.random() * 256);
      g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(4, 4);
    return t;
  }

  function makeTileTexture(color) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    g.fillStyle = color;
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = "rgba(0,0,0,0.15)";
    g.lineWidth = 2;
    for (let i = 0; i <= 128; i += 32) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i, 128);
      g.stroke();
      g.beginPath();
      g.moveTo(0, i);
      g.lineTo(128, i);
      g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(8, 8);
    return t;
  }

  function makePaperTexture() {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    g.fillStyle = "#e8dcc8";
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 800; i++) {
      g.fillStyle = `rgba(120,100,70,${Math.random() * 0.08})`;
      g.fillRect(Math.random() * 128, Math.random() * 128, 1, 1);
    }
    return new THREE.CanvasTexture(c);
  }

  const texWood = makeWoodTexture();
  const texPaper = makePaperTexture();

  // ---------- 音频（Web Audio 合成） ----------
  let audioCtx = null;
  let noiseNode = null;
  function ensureAudio() {
    if (audioCtx) return;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const bufferSize = 2 * audioCtx.sampleRate;
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * 0.02;
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = audioCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 180;
    const gain = audioCtx.createGain();
    gain.gain.value = 0.15;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(audioCtx.destination);
    src.start();
    noiseNode = { src, gain, filter };
  }

  function playPickup() {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(660, audioCtx.currentTime);
    o.frequency.exponentialRampToValueAtTime(220, audioCtx.currentTime + 0.3);
    g.gain.setValueAtTime(0.12, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.3);
    o.connect(g);
    g.connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.32);
  }

  function playTick() {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = "square";
    o.frequency.value = 880;
    g.gain.value = 0.03;
    o.connect(g);
    g.connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.04);
  }

  // ---------- 场景构建 ----------
  function clearWorld() {
    while (world.children.length) {
      const obj = world.children[0];
      world.remove(obj);
      obj.traverse((c) => {
        if (c.geometry) c.geometry.dispose();
        if (c.material) {
          if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
          else c.material.dispose();
        }
      });
    }
    colliders = [];
    interactables = [];
    portals = [];
    ambientLights = [];
  }

  function addBox(w, h, d, x, y, z, mat, opts = {}) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d, opts.seg || 1, opts.seg || 1, opts.seg || 1), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = !!opts.cast;
    mesh.receiveShadow = true;
    if (opts.rotY) mesh.rotation.y = opts.rotY;
    world.add(mesh);
    if (opts.collide !== false) {
      colliders.push({
        min: new THREE.Vector3(x - w / 2, y - h / 2, z - d / 2),
        max: new THREE.Vector3(x + w / 2, y + h / 2, z + d / 2),
      });
    }
    return mesh;
  }

  function addInteractable(mesh, data) {
    mesh.userData.interact = data;
    interactables.push(mesh);
  }

  function buildRoomShell(pal, layout) {
    const W = layout === "corridor" ? 8 : layout === "street" ? 24 : layout === "void" ? 30 : 16;
    const D = layout === "corridor" ? 40 : layout === "street" ? 30 : layout === "void" ? 30 : 16;
    const H = layout === "hotel" ? 6 : 4.5;

    world.background = new THREE.Color(pal.ambient);
    world.fog = new THREE.FogExp2(pal.fog, layout === "void" ? 0.035 : 0.045);

    const floorMat = new THREE.MeshStandardMaterial({
      color: pal.floor,
      roughness: 0.85,
      metalness: 0.05,
      map: layout === "lab" || layout === "hotel" ? makeTileTexture("#" + pal.floor.toString(16).padStart(6, "0")) : texWood,
    });
    const wallMat = new THREE.MeshStandardMaterial({
      color: pal.wall,
      roughness: 0.75,
      metalness: 0.02,
    });
    const ceilMat = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.9 });

    // 地板天花板
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D, 8, 8), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    world.add(floor);

    if (layout !== "street" && layout !== "void") {
      const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), ceilMat);
      ceil.rotation.x = Math.PI / 2;
      ceil.position.y = H;
      world.add(ceil);
    }

    // 墙
    const thick = 0.4;
    if (layout === "corridor") {
      addBox(thick, H, D, -W / 2, H / 2, 0, wallMat);
      addBox(thick, H, D, W / 2, H / 2, 0, wallMat);
      // 尽头墙可开洞做门
      addBox(W, H, thick, 0, H / 2, -D / 2, wallMat);
      addBox(W, H, thick, 0, H / 2, D / 2, wallMat);
    } else if (layout === "void") {
      // 只有地面与远雾
    } else if (layout === "street") {
      addBox(thick, H * 1.5, D, -W / 2, H * 0.75, 0, wallMat);
      addBox(thick, H * 1.5, D, W / 2, H * 0.75, 0, wallMat);
    } else {
      addBox(thick, H, D, -W / 2, H / 2, 0, wallMat);
      addBox(thick, H, D, W / 2, H / 2, 0, wallMat);
      addBox(W, H, thick, 0, H / 2, -D / 2, wallMat);
      addBox(W, H, thick, 0, H / 2, D / 2, wallMat);
    }

    // 光
    const amb = new THREE.AmbientLight(pal.light, layout === "lab" ? 0.55 : 0.35);
    world.add(amb);
    ambientLights.push(amb);

    const dir = new THREE.DirectionalLight(pal.light, layout === "galileo" ? 0.9 : 0.55);
    dir.position.set(4, 10, 3);
    dir.castShadow = true;
    dir.shadow.mapSize.set(512, 512);
    world.add(dir);

    const pt = new THREE.PointLight(pal.accent, 1.2, 25);
    pt.position.set(0, H - 0.5, 0);
    pt.castShadow = true;
    world.add(pt);
    ambientLights.push(pt);

    // 闪烁灯（大阪/暗黑）
    if (layout === "corridor" || layout === "hotel") {
      for (let i = -3; i <= 3; i++) {
        const fl = new THREE.PointLight(0xffffff, 0.4, 8);
        fl.position.set(0, H - 0.3, i * 5);
        fl.userData.flicker = true;
        fl.userData.base = 0.4;
        world.add(fl);
        ambientLights.push(fl);
      }
    }

    return { W, D, H };
  }

  function decorateLayout(cfg, dims, pal) {
    const { W, D, H } = dims;
    const accentMat = new THREE.MeshStandardMaterial({
      color: pal.accent,
      roughness: 0.4,
      metalness: 0.3,
      emissive: pal.accent,
      emissiveIntensity: 0.15,
    });
    const propMat = new THREE.MeshStandardMaterial({ color: 0x8b6914, roughness: 0.8, map: texWood });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.4, metalness: 0.8 });
    const paperMat = new THREE.MeshStandardMaterial({ color: 0xe8dcc8, roughness: 0.95, map: texPaper });

    // 布局特色道具
    if (cfg.layout === "shop") {
      // 货架
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        addBox(0.4, 2.2, 3, i * 3, 1.1, -2, propMat, { cast: true });
      }
      // 柜台
      addBox(3, 1, 0.8, 0, 0.5, 3, propMat, { cast: true });
      // 时钟
      const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.08, 32), metalMat);
      clock.rotation.x = Math.PI / 2;
      clock.position.set(0, 3.2, -D / 2 + 0.5);
      world.add(clock);
      const hand = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.28, 0.02), new THREE.MeshBasicMaterial({ color: 0x111 }));
      hand.position.set(0, 3.2, -D / 2 + 0.46);
      hand.rotation.z = -Math.PI / 2 + 0.2; // ~23:57 感
      world.add(hand);
      // 牛奶箱
      const box = addBox(0.6, 0.5, 0.45, 2.2, 0.25, 4.5, new THREE.MeshStandardMaterial({ color: 0xf5f5dc, roughness: 0.7 }), { cast: true, collide: false });
      addInteractable(box, { kind: "artifact", artifact: cfg.artifact, narrative: cfg.narrative });
    }

    if (cfg.layout === "corridor") {
      // 重复门框感
      for (let z = -D / 2 + 4; z < D / 2 - 2; z += 6) {
        addBox(0.15, 2.4, 0.15, -2.5, 1.2, z, propMat, { cast: true, collide: false });
        addBox(0.15, 2.4, 0.15, 2.5, 1.2, z, propMat, { cast: true, collide: false });
        addBox(5.2, 0.15, 0.15, 0, 2.4, z, propMat, { collide: false });
      }
    }

    if (cfg.layout === "lab") {
      addBox(2.5, 0.9, 1.2, -3, 0.45, 0, metalMat, { cast: true });
      addBox(1.5, 1.8, 0.6, 4, 0.9, -3, metalMat, { cast: true });
      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(0.15, 16, 16),
        new THREE.MeshStandardMaterial({ color: 0x4488ff, emissive: 0x4488ff, emissiveIntensity: 2 })
      );
      glow.position.set(-3, 1.1, 0);
      world.add(glow);
    }

    if (cfg.layout === "hotel") {
      // 柱子与吊灯暗示
      for (const x of [-4, 4]) {
        addBox(0.5, H, 0.5, x, H / 2, -2, new THREE.MeshStandardMaterial({ color: 0xc9a84c, metalness: 0.6, roughness: 0.3 }), { cast: true });
      }
      const chandelier = new THREE.PointLight(0xffeecc, 1.5, 20);
      chandelier.position.set(0, H - 0.8, 0);
      world.add(chandelier);
    }

    if (cfg.layout === "street") {
      // 路灯
      for (let z = -10; z <= 10; z += 8) {
        addBox(0.15, 3.5, 0.15, -6, 1.75, z, metalMat, { cast: true, collide: false });
        const lamp = new THREE.PointLight(pal.accent, 0.8, 12);
        lamp.position.set(-6, 3.4, z);
        world.add(lamp);
      }
      // 长椅
      addBox(2, 0.4, 0.6, 3, 0.4, 2, propMat, { cast: true });
    }

    if (cfg.layout === "archive") {
      for (let i = -3; i <= 3; i++) {
        addBox(0.5, 3.5, 2.5, i * 2.2, 1.75, -4, propMat, { cast: true });
      }
    }

    if (cfg.layout === "void") {
      // 半建成墙面
      addBox(8, 3, 0.3, 0, 1.5, -8, wallMatFrom(pal), { cast: true });
      const voidLight = new THREE.PointLight(0xffffff, 0.6, 40);
      voidLight.position.set(0, 5, 0);
      world.add(voidLight);
    }

    // 叙事锚点物件（中央）
    const anchor = new THREE.Mesh(
      new THREE.BoxGeometry(0.35, 0.08, 0.45),
      paperMat
    );
    anchor.position.set(0, 1.1, 1.5);
    anchor.castShadow = true;
    world.add(anchor);
    // 底座
    const pedestal = addBox(0.5, 1, 0.5, 0, 0.5, 1.5, propMat, { cast: true, collide: false });
    addInteractable(anchor, { kind: "artifact", artifact: cfg.artifact, narrative: cfg.narrative });
    addInteractable(pedestal, { kind: "artifact", artifact: cfg.artifact, narrative: cfg.narrative });

    // 发光提示环
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.45, 0.02, 8, 32),
      new THREE.MeshBasicMaterial({ color: pal.accent, transparent: true, opacity: 0.5 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, 0.05, 1.5);
    ring.userData.pulse = true;
    world.add(ring);

    // 幽灵残影（半透明人影）
    const ghostMat = new THREE.MeshStandardMaterial({
      color: 0xaaccff,
      transparent: true,
      opacity: 0.25,
      emissive: 0x4466aa,
      emissiveIntensity: 0.4,
      depthWrite: false,
    });
    const ghost = new THREE.Group();
    // CapsuleGeometry 在旧版 Three 可能不存在，回退为圆柱+球
    const bodyGeo = THREE.CapsuleGeometry
      ? new THREE.CapsuleGeometry(0.25, 0.8, 4, 8)
      : new THREE.CylinderGeometry(0.25, 0.25, 1.2, 12);
    const body = new THREE.Mesh(bodyGeo, ghostMat);
    body.position.y = 1.1;
    ghost.add(body);
    ghost.position.set(-3.5, 0, -2);
    ghost.userData.ghost = true;
    ghost.userData.mono = "……这里发生过的事，不会随着纸页合上而消失。";
    world.add(ghost);
    addInteractable(body, { kind: "ghost", text: ghost.userData.mono });

    function wallMatFrom(p) {
      return new THREE.MeshStandardMaterial({ color: p.wall, roughness: 0.8 });
    }
  }

  function placePortals(cfg, dims, pal) {
    const { D } = dims;
    const targets = (cfg.connections || []).filter((id) => sceneMap[id] && state.unlocked.has(id));
    const n = Math.min(targets.length, 8);
    for (let i = 0; i < n; i++) {
      const tid = targets[i];
      const tcfg = sceneMap[tid];
      const angle = (i / n) * Math.PI * 2;
      const r = Math.min(dims.W, dims.D) * 0.35;
      let x, z;
      if (cfg.layout === "corridor") {
        x = i % 2 === 0 ? -2.8 : 2.8;
        z = -D / 2 + 6 + Math.floor(i / 2) * 8;
      } else {
        x = Math.cos(angle) * r;
        z = Math.sin(angle) * r;
      }

      const doorMat = new THREE.MeshStandardMaterial({
        color: pal.accent,
        emissive: pal.accent,
        emissiveIntensity: 0.35,
        roughness: 0.5,
        metalness: 0.2,
        transparent: true,
        opacity: 0.85,
      });
      const door = addBox(1.2, 2.2, 0.15, x, 1.1, z, doorMat, { cast: true, collide: false });
      // 门框
      addBox(1.5, 0.12, 0.2, x, 2.25, z, new THREE.MeshStandardMaterial({ color: 0x333 }), { collide: false });

      // 标签精灵
      const label = makeTextSprite(tcfg.name.slice(0, 10), "#ffeecc");
      label.position.set(x, 2.5, z);
      world.add(label);

      door.userData.portal = tid;
      portals.push(door);
      addInteractable(door, {
        kind: "portal",
        target: tid,
        label: `${tcfg.book} · ${tcfg.name}`,
      });
    }
  }

  function makeTextSprite(text, color) {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 128;
    const g = c.getContext("2d");
    g.fillStyle = "rgba(0,0,0,0.55)";
    if (g.roundRect) g.roundRect(0, 20, 512, 88, 12);
    else g.fillRect(0, 20, 512, 88);
    g.fill();
    g.fillStyle = color;
    g.font = "bold 36px 'Noto Serif SC', serif";
    g.textAlign = "center";
    g.fillText(text, 256, 78);
    const tex = new THREE.CanvasTexture(c);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const spr = new THREE.Sprite(mat);
    spr.scale.set(2.4, 0.6, 1);
    return spr;
  }

  function loadScene(id) {
    const cfg = sceneMap[id];
    if (!cfg) return;
    clearWorld();
    world = new THREE.Scene();

    const pal = U.regions[cfg.region].palette;
    const dims = buildRoomShell(pal, cfg.layout);
    decorateLayout(cfg, dims, pal);
    placePortals(cfg, dims, pal);

    state.sceneId = id;
    state.visited.add(id);
    camera.position.set(0, 1.6, dims.D * 0.3);
    yaw = 0;
    pitch = 0;

    hud.title.textContent = cfg.name;
    hud.book.textContent = `${cfg.book} · ${cfg.year} · ${U.regions[cfg.region].name}`;
    hud.hint.textContent = "走近发光门或中央证物 · 按 E 交互 · M 打开全书地图 · ESC 释放鼠标";
    updateStats();
    updateInv();
    saveProgress();
  }

  // ---------- 交互 ----------
  const raycaster = new THREE.Raycaster();
  const center = new THREE.Vector2(0, 0);

  function getLookTarget() {
    raycaster.setFromCamera(center, camera);
    const hits = raycaster.intersectObjects(interactables, false);
    if (hits.length && hits[0].distance < 4) return hits[0].object;
    return null;
  }

  function toast(msg) {
    hud.toast.textContent = msg;
    hud.toast.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => hud.toast.classList.remove("show"), 3200);
  }

  function updateInv() {
    hud.inv.innerHTML = state.inventory.length
      ? state.inventory.map((a) => `<span class="chip">${a.name}</span>`).join("")
      : "<span class='dim'>证物袋空空</span>";
  }

  function updateStats() {
    const books = new Set([...state.visited].map((id) => sceneMap[id]?.book).filter(Boolean));
    hud.stats.textContent = `已访场景 ${state.visited.size}/${U.scenes.length} · 作品 ${books.size} · 证物 ${state.inventory.length}`;
  }

  function collectArtifact(art) {
    if (!art) return;
    if (state.inventory.some((a) => a.id === art.id)) {
      toast(`已持有：${art.name}`);
      return;
    }
    state.inventory.push(art);
    playPickup();
    toast(`获得证物：${art.name}`);
    updateInv();
    checkLinkages();
    // 解锁连接场景
    const cfg = sceneMap[state.sceneId];
    (cfg.connections || []).forEach((id) => state.unlocked.add(id));
    saveProgress();
  }

  function checkLinkages() {
    const ids = new Set(state.inventory.map((a) => a.id));
    U.linkages.forEach((link) => {
      if (link.requires.every((r) => ids.has(r))) {
        if (link.unlocks) state.unlocked.add(link.unlocks);
        toast(`联动解锁：${link.name} — ${link.text}`);
      }
    });
  }

  function interact() {
    if (state.transitioning || state.reading) return;
    const obj = getLookTarget();
    if (!obj || !obj.userData.interact) {
      toast("附近没有可交互之物");
      return;
    }
    const d = obj.userData.interact;
    if (d.kind === "portal") {
      transitionTo(d.target);
    } else if (d.kind === "artifact") {
      openLetter(d.narrative, d.artifact);
    } else if (d.kind === "ghost") {
      openLetter(d.text, null);
    }
  }

  function openLetter(text, artifact) {
    state.reading = true;
    document.exitPointerLock?.();
    hud.letterBody.textContent = text;
    hud.letter.classList.add("show");
    if (artifact) {
      hud.letter.dataset.artifact = JSON.stringify(artifact);
    } else {
      delete hud.letter.dataset.artifact;
    }
  }

  function closeLetter() {
    hud.letter.classList.remove("show");
    state.reading = false;
    if (hud.letter.dataset.artifact) {
      try {
        collectArtifact(JSON.parse(hud.letter.dataset.artifact));
      } catch (_) {}
    }
    canvas.requestPointerLock?.();
  }

  function transitionTo(id) {
    if (!sceneMap[id] || state.transitioning) return;
    if (!state.unlocked.has(id)) {
      toast("此门尚未解锁——继续收集证物");
      return;
    }
    state.transitioning = true;
    document.body.classList.add("fade");
    setTimeout(() => {
      loadScene(id);
      document.body.classList.remove("fade");
      state.transitioning = false;
      toast(`进入：${sceneMap[id].name}`);
    }, 450);
  }

  // ---------- 地图 UI ----------
  function buildMap() {
    const byRegion = {};
    U.scenes.forEach((s) => {
      (byRegion[s.region] ||= []).push(s);
    });
    hud.mapList.innerHTML = "";
    Object.keys(U.regions).forEach((rid) => {
      const reg = U.regions[rid];
      const block = document.createElement("div");
      block.className = "map-region";
      block.innerHTML = `<h3>${reg.name}<small>${reg.mood}</small></h3>`;
      const grid = document.createElement("div");
      grid.className = "map-grid";
      (byRegion[rid] || []).forEach((s) => {
        const btn = document.createElement("button");
        btn.className = "map-item" + (state.visited.has(s.id) ? " visited" : "") + (state.unlocked.has(s.id) ? "" : " locked");
        btn.innerHTML = `<b>${s.book}</b><span>${s.name}</span>`;
        btn.disabled = !state.unlocked.has(s.id);
        btn.onclick = () => {
          closeMap();
          transitionTo(s.id);
        };
        grid.appendChild(btn);
      });
      block.appendChild(grid);
      hud.mapList.appendChild(block);
    });
  }

  function openMap() {
    buildMap();
    state.reading = true;
    document.exitPointerLock?.();
    hud.map.classList.add("show");
  }

  function closeMap() {
    hud.map.classList.remove("show");
    state.reading = false;
    canvas.requestPointerLock?.();
  }

  // ---------- 存档 ----------
  function saveProgress() {
    try {
      localStorage.setItem(
        "higashino-city-v1",
        JSON.stringify({
          sceneId: state.sceneId,
          inventory: state.inventory,
          visited: [...state.visited],
          unlocked: [...state.unlocked],
        })
      );
    } catch (_) {}
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem("higashino-city-v1");
      if (!raw) return;
      const p = JSON.parse(raw);
      state.inventory = p.inventory || [];
      state.visited = new Set(p.visited || ["hub-shop"]);
      state.unlocked = new Set(p.unlocked || []);
      if (p.sceneId && sceneMap[p.sceneId]) state.sceneId = p.sceneId;
    } catch (_) {}
  }

  // ---------- 碰撞与移动 ----------
  function collides(pos) {
    const r = 0.35;
    for (const c of colliders) {
      if (
        pos.x + r > c.min.x &&
        pos.x - r < c.max.x &&
        pos.y + 0.2 > c.min.y &&
        pos.y < c.max.y &&
        pos.z + r > c.min.z &&
        pos.z - r < c.max.z
      ) {
        // 只挡身体高度
        if (c.max.y > 0.3 && c.min.y < 2) return true;
      }
    }
    return false;
  }

  // ---------- 主循环 ----------
  const clock = new THREE.Clock();
  let lastTick = 0;

  function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    state.clock += dt;

    // 闪烁灯
    world.traverse((o) => {
      if (o.isLight && o.userData.flicker) {
        o.intensity = o.userData.base * (0.7 + 0.3 * Math.sin(state.clock * 7 + o.position.z));
      }
      if (o.userData.pulse) {
        o.material.opacity = 0.35 + 0.25 * Math.sin(state.clock * 2);
      }
      if (o.userData.ghost) {
        o.position.y = Math.sin(state.clock) * 0.08;
        o.rotation.y = state.clock * 0.2;
      }
    });

    if (state.pointerLocked && !state.reading && !state.transitioning) {
      const speed = keys["ShiftLeft"] || keys["ShiftRight"] ? 8 : 4;
      direction.set(0, 0, 0);
      if (keys["KeyW"] || keys["ArrowUp"]) direction.z -= 1;
      if (keys["KeyS"] || keys["ArrowDown"]) direction.z += 1;
      if (keys["KeyA"] || keys["ArrowLeft"]) direction.x -= 1;
      if (keys["KeyD"] || keys["ArrowRight"]) direction.x += 1;
      if (direction.lengthSq() > 0) {
        direction.normalize();
        const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
        const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
        const move = new THREE.Vector3();
        move.addScaledVector(forward, direction.z * speed * dt);
        move.addScaledVector(right, -direction.x * speed * dt);
        const next = camera.position.clone().add(move);
        next.y = 1.6;
        const tryX = camera.position.clone();
        tryX.x = next.x;
        if (!collides(tryX)) camera.position.x = next.x;
        const tryZ = camera.position.clone();
        tryZ.z = next.z;
        if (!collides(tryZ)) camera.position.z = next.z;
      }
      euler.set(pitch, yaw, 0);
      camera.quaternion.setFromEuler(euler);
    }

    // 准星提示
    const look = getLookTarget();
    if (look && look.userData.interact) {
      hud.cross.classList.add("hot");
      const d = look.userData.interact;
      if (d.kind === "portal") hud.hint.textContent = `E · 进入「${d.label}」`;
      else if (d.kind === "artifact") hud.hint.textContent = `E · 检视「${d.artifact?.name || "叙事锚点"}」`;
      else if (d.kind === "ghost") hud.hint.textContent = "E · 凝视记忆残影";
    } else {
      hud.cross.classList.remove("hot");
    }

    // 时钟滴答
    if (state.clock - lastTick > 1) {
      lastTick = state.clock;
      if (sceneMap[state.sceneId]?.region === "hub") playTick();
    }

    renderer.render(world, camera);
  }

  // ---------- 事件 ----------
  window.addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  document.addEventListener("keydown", (e) => {
    keys[e.code] = true;
    if (e.code === "KeyE") interact();
    if (e.code === "KeyM") (hud.map.classList.contains("show") ? closeMap() : openMap());
    if (e.code === "Escape") {
      if (hud.letter.classList.contains("show")) closeLetter();
      else if (hud.map.classList.contains("show")) closeMap();
    }
  });
  document.addEventListener("keyup", (e) => {
    keys[e.code] = false;
  });

  document.addEventListener("mousemove", (e) => {
    if (!state.pointerLocked || state.reading) return;
    yaw -= e.movementX * 0.002;
    pitch -= e.movementY * 0.002;
    pitch = Math.max(-1.4, Math.min(1.4, pitch));
  });

  document.addEventListener("pointerlockchange", () => {
    state.pointerLocked = document.pointerLockElement === canvas;
  });

  hud.letterClose.addEventListener("click", closeLetter);
  hud.mapClose.addEventListener("click", closeMap);

  let started = false;
  function startGame() {
    if (started) return;
    started = true;
    try {
      ensureAudio();
      hud.start.classList.add("hide");
      loadProgress();
      loadScene(state.sceneId);
      canvas.requestPointerLock?.();
      animate();
    } catch (err) {
      started = false;
      console.error(err);
      fatal("启动失败：" + (err && err.message ? err.message : String(err)));
    }
  }

  if (!hud.startBtn) {
    fatal("找不到开始按钮 #start-btn");
    return;
  }
  hud.startBtn.addEventListener("click", startGame);
  hud.startBtn.addEventListener("touchend", (e) => {
    e.preventDefault();
    startGame();
  });

  canvas.addEventListener("click", () => {
    if (!hud.start.classList.contains("hide")) return;
    if (!state.reading) canvas.requestPointerLock();
  });
})();
