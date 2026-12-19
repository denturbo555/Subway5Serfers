import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// ============================================================================
// Subway Cash — Authentic Mobile 3D Subway Surfers Clone
// Original 3D models (Slick, Guard, Dog, Trains, Ramps, Barriers, Biomes),
// animations, textures, sounds, Curved World shader, and Casino (+/-, 2X, ÷2).
// ============================================================================

const LANES = [2.0, 0.0, -2.0]; // Screen LEFT = +2, CENTER = 0, RIGHT = -2
const LEVEL_SCALE = 10.0;
const ROAD_STEP = 18.0;
const TRAIN_TOP_Y = 2.88;
const TRAIN_BOUNDS = {
    1: { back: -2.76, front: 2.76 },
    3: { back: -2.76, front: 14.76 },
    5: { back: -2.76, front: 26.76 }
};
const RAMP_BACK = -3.79;
const RAMP_FRONT = 2.76;
const START_BALANCE = 0;

const container = document.getElementById('game-container');
const canvas = document.getElementById('game-canvas');
const loadingScreen = document.getElementById('loading-screen');
const loaderBar = document.getElementById('loader-bar');
const loaderText = document.getElementById('loader-text');
const startScreen = document.getElementById('start-screen');
const gameOverScreen = document.getElementById('game-over-screen');
const hudEl = document.getElementById('hud');
const distancePill = document.getElementById('distance-pill');
const runnerBalanceWrap = document.getElementById('runner-balance-wrap');
const runnerBalanceEl = document.getElementById('runner-balance');
const scoreEl = document.getElementById('score');
const multiplierBadge = document.getElementById('multiplier-badge');
const bestBalanceEl = document.getElementById('best-balance');
const distanceValEl = document.getElementById('distance-val');
const powerupsBar = document.getElementById('powerups-bar');
const popupsLayer = document.getElementById('popups-layer');
const screenFlash = document.getElementById('screen-flash');
const guardMeterEl = document.getElementById('guard-meter');
const guardBarFill = document.getElementById('guard-bar-fill');
const muteBtn = document.getElementById('mute-btn');

// Curve Shader Uniforms (ShaderController.cs / WorldCurveManager.cs)
const curveUniforms = {
    uBendX: { value: 0.0007 },
    uBendY: { value: -0.00035 }
};

let curveState = {
    curX: 0.0007,
    curY: -0.00035,
    targetX: 0.001,
    targetY: -0.0004,
    timer: 0,
    nextSwitch: 5.0
};

function applyCurveShader(material) {
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uBendX = curveUniforms.uBendX;
        shader.uniforms.uBendY = curveUniforms.uBendY;
        shader.vertexShader = `
            uniform float uBendX;
            uniform float uBendY;
        ` + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
            '#include <project_vertex>',
            `
            vec4 mvPosition = vec4( transformed, 1.0 );
            #ifdef USE_INSTANCING
                mvPosition = instanceMatrix * mvPosition;
            #endif
            mvPosition = modelViewMatrix * mvPosition;
            float distZ = max(0.0, -mvPosition.z);
            mvPosition.x += uBendX * distZ * distZ;
            mvPosition.y += uBendY * distZ * distZ;
            gl_Position = projectionMatrix * mvPosition;
            `
        );
    };
    material.customProgramCacheKey = () => 'curved-world-v2';
    return material;
}

// ============================================================================
// Audio Manager
// ============================================================================
class SoundManager {
    constructor() {
        this.muted = false;
        this.unlocked = false;
        this.sounds = {};
        this.theme = null;
        this.loadAll();
    }

    loadAll() {
        const files = {
            coin: './assets/sounds/coin.mp3',
            crash: './assets/sounds/crash.mp3',
            swap: './assets/sounds/swap.mp3',
            dodge: './assets/sounds/dodge.wav',
            jump: './assets/sounds/jump.wav',
            roll: './assets/sounds/roll.wav',
            guardStart: './assets/sounds/guard_start.mp3',
            guardClose: './assets/sounds/guard_close.mp3'
        };
        for (const [key, src] of Object.entries(files)) {
            const a = new Audio(src);
            a.preload = 'auto';
            a.volume = key === 'coin' ? 0.45 : 0.6;
            this.sounds[key] = a;
        }
        this.theme = new Audio('./assets/sounds/theme.mp3');
        this.theme.loop = true;
        this.theme.volume = 0.28;
    }

    unlock() {
        if (this.unlocked) return;
        this.unlocked = true;
        if (!this.muted && this.theme) {
            this.theme.play().catch(() => {});
        }
    }

    play(name, volume = null) {
        if (this.muted || !this.sounds[name]) return;
        try {
            const clone = this.sounds[name].cloneNode();
            clone.volume = volume !== null ? volume : this.sounds[name].volume;
            clone.play().catch(() => {});
        } catch (_) {}
    }

    toggleMute() {
        this.muted = !this.muted;
        muteBtn.textContent = this.muted ? '🔇' : '🔊';
        if (this.theme) {
            if (this.muted) this.theme.pause();
            else if (this.unlocked && gameState === 'playing') this.theme.play().catch(() => {});
        }
    }

    startMusic() {
        if (!this.muted && this.theme) {
            this.theme.currentTime = 0;
            this.theme.play().catch(() => {});
        }
    }

    stopMusic() {
        if (this.theme) this.theme.pause();
    }
}

const sfx = new SoundManager();
muteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    sfx.toggleMute();
});

// ============================================================================
// Three.js Scene, Sky Dome & Particles
// ============================================================================
let scene, camera, renderer;
let worldGroup, skyDome, particlesGroup;
let templates = {};
let materials = {};
let badgeTextures = {};
let glowTexture = null;
let sparkTexture = null;

let playerRoot = null;
let playerModel = null;
let playerMixer = null;
let playerActions = {};
let currentPlayerAction = null;

let guardRoot = null;
let guardMixer = null;
let guardActions = {};
let currentGuardAction = null;
let currentDogAction = null;

let gameState = 'loading'; // 'loading' | 'menu' | 'playing' | 'gameover'
let balance = START_BALANCE;
let peakBalance = START_BALANCE;
let bestRecord = Number(localStorage.getItem('subway_cash_best') || 0);
let distanceMeters = 0;
let speed = 14.0;

// Camera transition & shake
let camBlend = 0;
let camShake = 0;
let camLookAtPos = new THREE.Vector3(0, 1.2, -5);

// Player movement state
let targetLane = 1;
let prevLane = 1;
let playerX = 0;
let playerY = 0;
let playerZ = 0;
let playerVY = 0;
let isGrounded = true;
let isRolling = false;
let rollTimer = 0;
let jumpQueued = false;
let rollQueued = false;
let stumbleTimer = 0;
let guardDistance = 2.6;
let invulnTimer = 0;
let leanAngle = 0;

let doubleTimer = 0;

// World chunks & entities
let roadChunks = [];
let nextChunkZ = -ROAD_STEP;
let chunkCounter = 0;
let biomeIndex = 0; // 0 = City, 1 = Forest, 2 = Brick Tunnel, 3 = Station
let biomeTileIndex = 0;
const BIOME_LENGTHS = [8, 6, 2, 6];

let obstacles = [];
let pickups = [];
let particles = [];

function formatRubles(val) {
    return Math.max(0, Math.floor(val)).toLocaleString('en-US');
}

function createSkyTexture() {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0.0, '#1678e6');
    grad.addColorStop(0.45, '#3eb5ff');
    grad.addColorStop(0.76, '#9ae6ff');
    grad.addColorStop(1.0, '#daf8ff');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    // Stylized Subway Surfers puffy clouds
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    const clouds = [
        [80, 250, 42], [115, 245, 52], [155, 255, 36],
        [330, 220, 46], [372, 212, 56], [418, 224, 38],
        [220, 285, 34], [252, 280, 42], [285, 288, 30]
    ];
    for (const [cx, cy, r] of clouds) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createRadialGlowTexture(inner, mid, outer) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, inner);
    g.addColorStop(0.45, mid);
    g.addColorStop(1, outer);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createBadgeTexture(text, bgStart, bgEnd, textColor = '#ffffff', strokeColor = '#07140b') {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d');

    ctx.clearRect(0, 0, 256, 128);
    ctx.save();
    ctx.shadowColor = bgStart;
    ctx.shadowBlur = 16;
    const grad = ctx.createLinearGradient(0, 14, 0, 114);
    grad.addColorStop(0, bgStart);
    grad.addColorStop(1, bgEnd);
    ctx.fillStyle = grad;
    roundRect(ctx, 18, 20, 220, 88, 26);
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = 6;
    ctx.strokeStyle = strokeColor;
    roundRect(ctx, 18, 20, 220, 88, 26);
    ctx.stroke();

    ctx.font = text === '÷2'
        ? '900 62px "Arial Black", Arial, sans-serif'
        : '900 54px Montserrat, Arial Black, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 9;
    ctx.strokeStyle = strokeColor;
    ctx.strokeText(text, 128, 66);
    ctx.fillStyle = textColor;
    ctx.fillText(text, 128, 66);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function initBadgeTextures() {
    badgeTextures['+100'] = createBadgeTexture('+100', '#2dff7a', '#06993d', '#ffffff', '#052b12');
    badgeTextures['+250'] = createBadgeTexture('+250', '#38ff99', '#00a859', '#ffffff', '#052b12');
    badgeTextures['+500'] = createBadgeTexture('+500', '#00f59b', '#008c6b', '#fff8b3', '#03291b');
    badgeTextures['+1000'] = createBadgeTexture('+1000', '#ffd93b', '#ff8800', '#ffffff', '#3d1c00');
    badgeTextures['-500'] = createBadgeTexture('-500', '#ff4757', '#a80018', '#ffffff', '#290005');
    badgeTextures['-1500'] = createBadgeTexture('-1500', '#ff3045', '#870011', '#ffd6d6', '#290005');
    badgeTextures['-5000'] = createBadgeTexture('-5000', '#ff1736', '#5e000b', '#ffffff', '#1a0003');
    badgeTextures['÷2'] = createBadgeTexture('÷2', '#ff2942', '#940014', '#ffffff', '#2b0005');
    badgeTextures['2X'] = createBadgeTexture('2X ★', '#ffe347', '#ff7b00', '#ffffff', '#3d1800');
    glowTexture = createRadialGlowTexture('rgba(255,244,150,0.85)', 'rgba(255,200,40,0.35)', 'rgba(255,180,0,0)');
    sparkTexture = createRadialGlowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0.65)', 'rgba(255,255,255,0)');
}

function initThree() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x6cc6ff);
    scene.fog = new THREE.Fog(0x9ce2ff, 48, 145);

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera = new THREE.PerspectiveCamera(64, w / h, 0.1, 220);
    camera.position.set(1.15, 1.85, 3.2);

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;

    // Vibrant cartoon daylight rig
    const hemi = new THREE.HemisphereLight(0xeef8ff, 0x4b5878, 1.45);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4d6, 1.55);
    sun.position.set(14, 28, -12);
    scene.add(sun);

    const fill = new THREE.DirectionalLight(0x9ad8ff, 0.55);
    fill.position.set(-10, 8, 18);
    scene.add(fill);

    // Sky Dome
    const skyGeo = new THREE.SphereGeometry(170, 24, 16);
    const skyMat = new THREE.MeshBasicMaterial({
        map: createSkyTexture(),
        side: THREE.BackSide,
        fog: false,
        depthWrite: false
    });
    skyDome = new THREE.Mesh(skyGeo, skyMat);
    scene.add(skyDome);

    worldGroup = new THREE.Group();
    scene.add(worldGroup);

    particlesGroup = new THREE.Group();
    scene.add(particlesGroup);

    if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(onResize).observe(container);
    }
    window.addEventListener('resize', onResize);
}

function onResize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
}

// ============================================================================
// Asset Loading
// ============================================================================
async function loadAssets() {
    initBadgeTextures();

    const texLoader = new THREE.TextureLoader();
    const loadTex = (url) => new Promise((resolve, reject) => {
        texLoader.load(url, (t) => {
            t.flipY = false;
            t.colorSpace = THREE.SRGBColorSpace;
            t.anisotropy = 4;
            resolve(t);
        }, undefined, reject);
    });

    const gltfLoader = new GLTFLoader();
    const loadGLB = (url, progressWeight, baseProgress) => new Promise((resolve, reject) => {
        gltfLoader.load(
            url,
            resolve,
            (xhr) => {
                if (xhr.total > 0) {
                    const pct = Math.min(99, Math.round(baseProgress + (xhr.loaded / xhr.total) * progressWeight));
                    loaderBar.style.width = `${pct}%`;
                    loaderText.textContent = `Загрузка 3D моделей... ${pct}%`;
                }
            },
            reject
        );
    });

    loaderBar.style.width = '10%';
    loaderText.textContent = 'Загрузка текстур...';

    const [mainTex, trainsTex, slickTex, enemiesTex, shadowTex] = await Promise.all([
        loadTex('./assets/textures/maintx.png'),
        loadTex('./assets/textures/trains.png'),
        loadTex('./assets/textures/avatar_slick.png'),
        loadTex('./assets/textures/enemies.png'),
        loadTex('./assets/textures/shadow.png')
    ]);

    materials.main = applyCurveShader(new THREE.MeshLambertMaterial({ map: mainTex, side: THREE.DoubleSide }));
    materials.trains = applyCurveShader(new THREE.MeshLambertMaterial({ map: trainsTex, side: THREE.DoubleSide }));
    materials.shadow = applyCurveShader(new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.68 }));
    materials.slick = applyCurveShader(new THREE.MeshLambertMaterial({ map: slickTex }));
    materials.guard = applyCurveShader(new THREE.MeshLambertMaterial({ map: enemiesTex }));
    materials.headlight = applyCurveShader(new THREE.MeshBasicMaterial({ color: 0xfff5b8 }));
    materials.headlightGlow = applyCurveShader(new THREE.MeshBasicMaterial({ color: 0xffe478, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }));
    materials.coinGlow = applyCurveShader(new THREE.MeshBasicMaterial({ map: glowTexture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));

    const [levelGltf, playerGltf, guardGltf] = await Promise.all([
        loadGLB('./assets/models/level_props.glb', 45, 15),
        loadGLB('./assets/models/player.glb', 25, 60),
        loadGLB('./assets/models/guard.glb', 15, 85)
    ]);

    loaderBar.style.width = '100%';
    loaderText.textContent = 'Готово!';

    levelGltf.scene.traverse((obj) => {
        if (obj.isMesh) {
            obj.frustumCulled = false;
            if (Array.isArray(obj.material)) {
                obj.material = obj.material.map(m => (m.name === 'shadow' ? materials.shadow : (m.name === 'trains' ? materials.trains : materials.main)));
            } else {
                const n = obj.material?.name;
                obj.material = n === 'trains' ? materials.trains : (n === 'shadow' ? materials.shadow : materials.main);
            }
        }
    });
    for (const child of levelGltf.scene.children) {
        templates[child.name] = child;
    }

    setupPlayer(playerGltf);
    setupGuard(guardGltf);

    bestBalanceEl.textContent = `${formatRubles(bestRecord)} ₽`;
}

function setupPlayer(gltf) {
    playerRoot = new THREE.Group();
    playerModel = gltf.scene;
    playerModel.scale.setScalar(13.0);
    playerModel.traverse((obj) => {
        if (obj.isMesh) {
            obj.frustumCulled = false;
            if (obj.name === 'jumpBooster') {
                obj.visible = false;
            } else {
                obj.material = materials.slick;
            }
        }
    });
    playerRoot.add(playerModel);

    const shadowGeo = new THREE.PlaneGeometry(1.15, 1.15);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMesh = new THREE.Mesh(shadowGeo, materials.shadow);
    shadowMesh.position.y = 0.04;
    playerRoot.add(shadowMesh);

    scene.add(playerRoot);

    playerMixer = new THREE.AnimationMixer(playerModel);
    for (const clip of gltf.animations) {
        const action = playerMixer.clipAction(clip);
        if (
            clip.name === 'jump' || clip.name === 'dodgeLeft' || clip.name === 'dodgeRight' ||
            clip.name === 'roll' || clip.name === 'landing' || clip.name === 'introRun' ||
            clip.name.startsWith('stumble') || clip.name.startsWith('death_') || clip.name === 'caught'
        ) {
            action.setLoop(THREE.LoopOnce);
            action.clampWhenFinished = true;
        }
        playerActions[clip.name] = action;
    }

    playerMixer.addEventListener('finished', (e) => {
        if (gameState !== 'playing') return;
        const finishedName = e.action.getClip().name;
        if (finishedName === 'jump') {
            if (!isGrounded) playPlayerAnim('hangtime', 0.08);
        } else if (!finishedName.startsWith('death_') && finishedName !== 'caught') {
            if (isGrounded && !isRolling) {
                playPlayerAnim('run', 0.08);
            }
        }
    });

    playPlayerAnim(playerActions['idlePaint'] ? 'idlePaint' : 'run', 0);
}

function playPlayerAnim(name, fade = 0.09) {
    const next = playerActions[name] || playerActions['run'];
    if (!next || next === currentPlayerAction) return;
    if (currentPlayerAction) currentPlayerAction.fadeOut(fade);
    next.reset().fadeIn(fade).play();
    currentPlayerAction = next;
}

function setupGuard(gltf) {
    guardRoot = new THREE.Group();
    const model = gltf.scene;
    model.scale.setScalar(10.5);
    model.traverse((obj) => {
        if (obj.isMesh) {
            obj.frustumCulled = false;
            obj.material = materials.guard;
        }
        if (obj.name === 'dog_prefab') {
            obj.position.x = -0.06;
            obj.position.z = 0.02;
        }
    });
    guardRoot.add(model);

    // Blob shadow under Guard & Dog
    const shadowGeo = new THREE.PlaneGeometry(1.5, 1.3);
    shadowGeo.rotateX(-Math.PI / 2);
    const gShadow = new THREE.Mesh(shadowGeo, materials.shadow);
    gShadow.position.set(0, 0.04, -0.8);
    guardRoot.add(gShadow);

    scene.add(guardRoot);

    guardMixer = new THREE.AnimationMixer(model);
    for (const clip of gltf.animations) {
        const action = guardMixer.clipAction(clip);
        if (
            clip.name === 'Guard_jump' || clip.name === 'Guard_dodgeLeft' || clip.name === 'Guard_dodgeRigth' ||
            clip.name === 'Guard_grap after' || clip.name === 'catch_1' || clip.name === 'catchPlayer' ||
            clip.name === 'Dog_jump' || clip.name === 'catch'
        ) {
            action.setLoop(THREE.LoopOnce);
            action.clampWhenFinished = true;
        }
        guardActions[clip.name] = action;
    }

    guardMixer.addEventListener('finished', (e) => {
        if (gameState !== 'playing') return;
        const n = e.action.getClip().name;
        if (n.startsWith('Guard_') && n !== 'catch_1' && n !== 'catchPlayer') {
            playGuardAnim('Guard_Run', 0.12);
        } else if (n.startsWith('Dog_') && n !== 'catch') {
            playDogAnim('Dog_Run', 0.12);
        }
    });

    playGuardAnim('Guard_Run', 0);
    playDogAnim('Dog_Run', 0);
}

function playGuardAnim(name, fade = 0.1) {
    const next = guardActions[name] || guardActions['Guard_Run'];
    if (!next || next === currentGuardAction) return;
    if (currentGuardAction) currentGuardAction.fadeOut(fade);
    next.reset().fadeIn(fade).play();
    currentGuardAction = next;
}

function playDogAnim(name, fade = 0.1) {
    const next = guardActions[name] || guardActions['Dog_Run'];
    if (!next || next === currentDogAction) return;
    if (currentDogAction) currentDogAction.fadeOut(fade);
    next.reset().fadeIn(fade).play();
    currentDogAction = next;
}

// ============================================================================
// 3D Particles
// ============================================================================
function spawnBurst(x, y, z, colorHex, count = 8, spread = 1.6) {
    for (let i = 0; i < count; i++) {
        const mat = applyCurveShader(new THREE.MeshBasicMaterial({
            map: sparkTexture,
            color: colorHex,
            transparent: true,
            opacity: 0.95,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide
        }));
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.32), mat);
        mesh.position.set(x, y, z);
        mesh.frustumCulled = false;
        particlesGroup.add(mesh);

        particles.push({
            mesh,
            vx: (Math.random() - 0.5) * spread * 2.2,
            vy: 1.5 + Math.random() * spread * 2.2,
            vz: (Math.random() - 0.5) * spread * 2.0,
            life: 0.42 + Math.random() * 0.2,
            maxLife: 0.62
        });
    }
}

function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life -= dt;
        if (p.life <= 0) {
            particlesGroup.remove(p.mesh);
            p.mesh.material.dispose();
            particles.splice(i, 1);
            continue;
        }
        p.vy -= 9.5 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        const alpha = THREE.MathUtils.clamp(p.life / p.maxLife, 0, 1);
        p.mesh.material.opacity = alpha;
        p.mesh.scale.setScalar(0.6 + (1 - alpha) * 0.7);
    }
}

// ============================================================================
// World Generation — City, Forest, Brick Tunnel, Subway Overpass
// ============================================================================
function spawnMesh(name, scale = LEVEL_SCALE) {
    const src = templates[name];
    if (!src) return null;
    const clone = src.clone();
    clone.scale.set(scale, scale, scale);
    clone.frustumCulled = false;
    return clone;
}

function createBadgeMesh(key) {
    const tex = badgeTextures[key];
    const mat = applyCurveShader(new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false
    }));
    const geo = new THREE.PlaneGeometry(1.45, 0.72);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
}

function spawnRoadTile(zStart, spawnContent = true) {
    const group = new THREE.Group();
    group.position.set(0, 0, zStart);

    if (chunkCounter >= 4) {
        if (biomeTileIndex >= BIOME_LENGTHS[biomeIndex]) {
            biomeIndex = (biomeIndex + 1) % 4;
            biomeTileIndex = 0;
        }
    }

    const isTunnel = biomeIndex === 2;
    const isForest = biomeIndex === 1;
    const isSubway = biomeIndex === 3;

    if (isTunnel) {
        if (biomeTileIndex === 0) {
            const roadT = spawnMesh('road_tunnels');
            if (roadT) group.add(roadT);
            const tun = spawnMesh('tunnel_m');
            if (tun) group.add(tun);
            obstacles.push(
                { kind: 'wall', isMoving: false, speedZ: 0, lane: 0, mesh: tun, zMin: zStart + 10.6, zMax: zStart + 24.2, topY: 9.0, hit: false },
                { kind: 'wall', isMoving: false, speedZ: 0, lane: 2, mesh: tun, zMin: zStart + 10.6, zMax: zStart + 24.2, topY: 9.0, hit: false }
            );
            spawnBonusLine(1, zStart + 12.5, 2, 4.5, 0.95, '+250');
        }
    } else if (isForest) {
        const roadMesh = spawnMesh('road');
        if (roadMesh) group.add(roadMesh);

        if (biomeTileIndex === 0) {
            const forest = spawnMesh('forest_3');
            if (forest) group.add(forest);
        }
        if (biomeTileIndex % 2 === 0) addTrackSignals(group);
    } else if (isSubway) {
        const roadMesh = spawnMesh('road');
        if (roadMesh) group.add(roadMesh);

        if (biomeTileIndex === 0) {
            const sub = spawnMesh('subway_3');
            if (sub) group.add(sub);
        }
        if (biomeTileIndex % 2 === 0) addTrackSignals(group);
    } else {
        const roadMesh = spawnMesh('road');
        if (roadMesh) group.add(roadMesh);

        if (biomeTileIndex % 2 === 0) {
            const bRight = spawnMesh('buildings');
            if (bRight) group.add(bRight);

            const bLeft = spawnMesh('buildings');
            if (bLeft) {
                bLeft.scale.set(-LEVEL_SCALE, LEVEL_SCALE, LEVEL_SCALE);
                group.add(bLeft);
            }
        }
        if (biomeTileIndex % 2 === 1) addTrackSignals(group);
    }

    worldGroup.add(group);
    roadChunks.push({ group, zStart, zEnd: zStart + ROAD_STEP });

    if (spawnContent && chunkCounter >= 2 && !isTunnel) {
        populateTile(zStart, chunkCounter);
    }
    chunkCounter++;
    if (chunkCounter > 4) biomeTileIndex++;
}

function addTrackSignals(group) {
    const sigR = spawnMesh('lightSignal');
    if (sigR) {
        sigR.position.set(-3.1, 0, 9.0);
        group.add(sigR);
    }
    const sigL = spawnMesh('lightSignal');
    if (sigL) {
        sigL.position.set(3.1, 0, 9.0);
        group.add(sigL);
    }
}

function shuffledLanes() {
    const arr = [0, 1, 2];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function isLaneOccupied(lane, zMin, zMax, padding = 3.5) {
    for (const obs of obstacles) {
        if (obs.lane !== lane) continue;
        if (zMax + padding >= obs.zMin && zMin - padding <= obs.zMax) return true;
    }
    return false;
}

function populateTile(zStart, tileIdx) {
    if (tileIdx % 2 === 1) return;

    const [laneA, laneB, laneC] = shuffledLanes();
    const pattern = tileIdx === 2 ? 1 : Math.floor(Math.random() * 6);
    const pickMinus = () => {
        const r = Math.random();
        if (r < 0.45) return '-500';
        if (r < 0.78) return '-1500';
        if (r < 0.92) return '÷2';
        return '-5000';
    };
    const pickBonus = () => {
        const r = Math.random();
        if (r < 0.48) return '+100';
        if (r < 0.75) return '+250';
        if (r < 0.92) return '+500';
        return Math.random() < 0.45 ? '2X' : '+1000';
    };

    if (pattern === 0) {
        // Classic s-b-s-b: 5-car train, barriers on laneB, 3-car train on laneC
        spawnTrain(laneA, zStart + 4.0, 5, true, false);
        spawnBarrier(laneB, zStart + 5.0, 'blocker_jump');
        if (Math.random() < 0.45) spawnSinglePickup(laneB, zStart + 5.0, 2.1, '+250');
        spawnBarrier(laneB, zStart + 18.0, 'blocker_roll');
        spawnTrain(laneC, zStart + 13.0, 3, true, false);
        if (Math.random() < 0.4) {
            spawnBonusLine(laneC, zStart + 2.5, 2, 2.4, 0.9, '+100');
        } else if (Math.random() < 0.45) {
            // Optional side minus before train (player can stay on laneB)
            spawnSinglePickup(laneC, zStart + 4.5, 1.05, pickMinus());
        }
    } else if (pattern === 1) {
        // Choice chunk: Ramp onto 3-car train + Moving oncoming train + Barrier
        spawnRampWithTrain(laneA, zStart + 4.0, 3);
        spawnTrain(laneB, zStart + 36.0, 3, false, true);
        spawnBarrier(laneC, zStart + 9.0, 'blocker_standard');
        if (Math.random() < 0.45) {
            spawnSinglePickup(laneC, zStart + 3.0, 0.95, '+100');
        }
        if (Math.random() < 0.5) {
            spawnSinglePickup(laneB, zStart + 8.0, 1.05, Math.random() < 0.55 ? pickBonus() : pickMinus());
        }
    } else if (pattern === 2) {
        // Moving Train Rush: 2 oncoming trains + 1 clear barrier lane
        spawnTrain(laneA, zStart + 32.0, 1, false, true);
        spawnTrain(laneB, zStart + 46.0, 3, false, true);
        spawnBarrier(laneC, zStart + 10.0, Math.random() < 0.5 ? 'blocker_jump' : 'blocker_roll');
        if (Math.random() < 0.4) {
            spawnBonusLine(laneC, zStart + 2.5, 2, 2.3, 0.95, '+100');
        }
        if (Math.random() < 0.45) {
            spawnSinglePickup(laneA, zStart + 7.0, 1.05, pickMinus());
        }
    } else if (pattern === 3) {
        // Train-Top Hopping: Ramp + 3-car train + parallel 3-car train + clear laneC
        spawnRampWithTrain(laneA, zStart + 3.0, 3);
        spawnTrain(laneB, zStart + 10.5, 3, true, false);
        if (Math.random() < 0.4) {
            spawnBonusLine(laneC, zStart + 4.5, 2, 2.4, 0.95, '+100');
        } else if (Math.random() < 0.4) {
            spawnSinglePickup(laneC, zStart + 12.0, 1.05, pickMinus());
        }
        spawnBarrier(laneC, zStart + 25.0, 'blocker_jump');
    } else if (pattern === 4) {
        // Barriers + parked & oncoming train
        spawnBarrier(laneA, zStart + 6.0, 'blocker_standard');
        spawnTrain(laneA, zStart + 21.0, 1, true, false);
        spawnBarrier(laneB, zStart + 12.0, 'blocker_roll');
        if (Math.random() < 0.4) spawnSinglePickup(laneB, zStart + 12.0, 0.7, '+250');
        spawnTrain(laneC, zStart + 40.0, 1, false, true);
        if (Math.random() < 0.45) {
            spawnSinglePickup(laneC, zStart + 8.0, 1.05, pickMinus());
        }
    } else {
        // Casino Choice: 1 clean bonus lane vs 1 side minus lane + 3-car train
        spawnTrain(laneA, zStart + 14.0, 3, true, false);
        spawnSinglePickup(laneB, zStart + 10.0, 1.1, pickBonus());
        if (Math.random() < 0.65) {
            spawnSinglePickup(laneC, zStart + 10.0, 1.1, pickMinus());
        }
        spawnBarrier(laneB, zStart + 22.0, Math.random() < 0.5 ? 'blocker_jump' : 'blocker_roll');
    }
}

function spawnRampWithTrain(lane, rampZ, cars = 3) {
    const trainZ = rampZ + 5.95;
    const totalMin = rampZ + RAMP_BACK;
    const totalMax = trainZ + TRAIN_BOUNDS[cars].front;
    if (isLaneOccupied(lane, totalMin, totalMax, 2.0)) return;
    spawnRamp(lane, rampZ, totalMin, trainZ + TRAIN_BOUNDS[cars].back + 0.25);
    spawnTrain(lane, trainZ, cars, true, false, true);
}

function spawnTrain(lane, zPivot, cars = 3, spawnRoofPickups = false, isMoving = false, skipOverlapCheck = false) {
    const bounds = TRAIN_BOUNDS[cars] || TRAIN_BOUNDS[3];
    const zMin = zPivot + bounds.back;
    const zMax = zPivot + bounds.front;
    if (!skipOverlapCheck && isLaneOccupied(lane, zMin, zMax, isMoving ? 10.0 : 4.0)) return;

    const suffix = cars === 1 ? '' : `_${cars}`;
    const types = isMoving ? ['train_sub', 'train_standard'] : ['train_sub', 'train_standard', 'train_cargo'];
    const kind = types[Math.floor(Math.random() * types.length)] + suffix;
    const baseMesh = spawnMesh(kind, LEVEL_SCALE);
    if (!baseMesh) return;

    const containerGroup = new THREE.Group();
    containerGroup.position.set(LANES[lane], 0, zPivot);
    containerGroup.add(baseMesh);

    let speedZ = 0;
    if (isMoving) {
        speedZ = -(11.5 + Math.random() * 4.5);
        const hlGeo = new THREE.CircleGeometry(0.22, 12);
        const hlLeft = new THREE.Mesh(hlGeo, materials.headlight);
        hlLeft.rotation.y = Math.PI;
        hlLeft.position.set(0.45, 0.95, bounds.back - 0.05);
        containerGroup.add(hlLeft);

        const hlRight = new THREE.Mesh(hlGeo, materials.headlight);
        hlRight.rotation.y = Math.PI;
        hlRight.position.set(-0.45, 0.95, bounds.back - 0.05);
        containerGroup.add(hlRight);

        const beamGeo = new THREE.PlaneGeometry(1.45, 4.2);
        beamGeo.rotateX(-Math.PI / 2);
        const beam = new THREE.Mesh(beamGeo, materials.headlightGlow);
        beam.position.set(0, 0.06, bounds.back - 2.1);
        containerGroup.add(beam);
    }

    worldGroup.add(containerGroup);

    obstacles.push({
        kind: 'train',
        isMoving,
        speedZ,
        lane,
        mesh: containerGroup,
        zMin,
        zMax,
        topY: TRAIN_TOP_Y,
        hit: false
    });

    if (spawnRoofPickups) {
        const midZ = (zMin + zMax) * 0.5;
        const r = Math.random();
        if (cars >= 3) {
            if (r < 0.38) {
                spawnBonusLine(lane, zMin + 3.5, 2, 3.2, TRAIN_TOP_Y + 0.85, '+250');
            } else if (r < 0.58) {
                spawnSinglePickup(lane, midZ, TRAIN_TOP_Y + 0.95, r < 0.48 ? '+500' : '2X');
            } else if (r < 0.76) {
                spawnSinglePickup(lane, zMax - 3.0, TRAIN_TOP_Y + 0.95, r < 0.68 ? '-500' : '÷2');
            }
        } else {
            if (r < 0.32) {
                spawnSinglePickup(lane, midZ, TRAIN_TOP_Y + 0.95, r < 0.22 ? '+250' : '2X');
            } else if (r < 0.48) {
                spawnSinglePickup(lane, midZ, TRAIN_TOP_Y + 0.95, '-500');
            }
        }
    }
}

function spawnRamp(lane, zPivot, colMin = null, colMax = null) {
    const mesh = spawnMesh('train_ramp', LEVEL_SCALE);
    if (!mesh) return;
    mesh.position.set(LANES[lane], 0, zPivot);
    worldGroup.add(mesh);

    obstacles.push({
        kind: 'ramp',
        isMoving: false,
        speedZ: 0,
        lane,
        mesh,
        zMin: colMin !== null ? colMin : (zPivot + RAMP_BACK),
        zMax: colMax !== null ? colMax : (zPivot + RAMP_FRONT),
        topY: TRAIN_TOP_Y,
        hit: false
    });
}

function spawnBarrier(lane, zCenter, kind) {
    if (isLaneOccupied(lane, zCenter - 0.8, zCenter + 0.8, 3.0)) return;
    const group = new THREE.Group();
    group.position.set(LANES[lane], 0, zCenter);

    const mesh = spawnMesh(kind, LEVEL_SCALE);
    if (!mesh) return;
    group.add(mesh);

    const sGeo = new THREE.PlaneGeometry(1.75, 0.9);
    sGeo.rotateX(-Math.PI / 2);
    const sMesh = new THREE.Mesh(sGeo, materials.shadow);
    sMesh.position.y = 0.03;
    group.add(sMesh);

    worldGroup.add(group);

    obstacles.push({
        kind,
        isMoving: false,
        speedZ: 0,
        lane,
        mesh: group,
        zMin: zCenter - 0.75,
        zMax: zCenter + 0.75,
        topY: kind === 'blocker_roll' ? 2.9 : 1.35,
        hit: false
    });
}

function spawnBonusLine(lane, zStart, count, spacing, y, key) {
    for (let i = 0; i < count; i++) {
        spawnSinglePickup(lane, zStart + i * spacing, y, key);
    }
}

function spawnSinglePickup(lane, z, y, key) {
    const group = new THREE.Group();
    group.position.set(LANES[lane], y, z);

    const isMinus = key.startsWith('-') || key === '÷2';
    const isDouble = key === '2X';

    if (isDouble) {
        const star = spawnMesh('doubleScoreMultiplier', LEVEL_SCALE * 1.35);
        if (star) group.add(star);
        const halo = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), materials.coinGlow);
        halo.position.z = -0.05;
        group.add(halo);
        const badge = createBadgeMesh('2X');
        badge.position.y = 0.85;
        badge.rotation.y = Math.PI;
        group.add(badge);
    } else if (!isMinus) {
        const coin = spawnMesh('coin', LEVEL_SCALE * 1.15);
        if (coin) group.add(coin);
        const halo = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 1.25), materials.coinGlow);
        halo.position.z = -0.04;
        group.add(halo);
        const badge = createBadgeMesh(key);
        badge.scale.setScalar(0.75);
        badge.position.y = 0.62;
        badge.rotation.y = Math.PI;
        group.add(badge);
    } else {
        const badge = createBadgeMesh(key);
        badge.scale.setScalar(1.08);
        badge.position.y = 0.25;
        badge.rotation.y = Math.PI;
        group.add(badge);
    }

    worldGroup.add(group);

    let op = 'add';
    let value = 100;
    if (key === '2X') { op = 'mul'; value = 2; }
    else if (key === '÷2') { op = 'div'; value = 2; }
    else if (key.startsWith('-')) { op = 'sub'; value = Math.abs(parseInt(key, 10)); }
    else { op = 'add'; value = parseInt(key, 10); }

    pickups.push({
        kind: isMinus ? 'minus' : (isDouble ? 'double' : 'bonus'),
        key,
        op,
        value,
        lane,
        mesh: group,
        spinTarget: !isMinus ? group.children[0] : null,
        collected: false,
        baseY: y,
        phase: z * 0.45
    });
}

// ============================================================================
// Controls — Finger Swipe / Drag across screen + Keyboard
// ============================================================================
let dragActive = false;
let dragStartX = 0;
let dragStartY = 0;
let dragTriggered = false;

function handleSwipeLeft() {
    if (gameState !== 'playing' || stumbleTimer > 0) return;
    if (targetLane > 0) {
        prevLane = targetLane;
        targetLane--;
        sfx.play('dodge', 0.45);
        if (isGrounded && !isRolling) playPlayerAnim('dodgeLeft', 0.05);
        if (guardActions['Guard_dodgeLeft']) playGuardAnim('Guard_dodgeLeft', 0.08);
    }
}

function handleSwipeRight() {
    if (gameState !== 'playing' || stumbleTimer > 0) return;
    if (targetLane < 2) {
        prevLane = targetLane;
        targetLane++;
        sfx.play('dodge', 0.45);
        if (isGrounded && !isRolling) playPlayerAnim('dodgeRight', 0.05);
        if (guardActions['Guard_dodgeRigth']) playGuardAnim('Guard_dodgeRigth', 0.08);
    }
}

function handleSwipeUp() {
    if (gameState !== 'playing') return;
    if (isGrounded) {
        triggerJump();
    } else {
        jumpQueued = true;
    }
}

function handleSwipeDown() {
    if (gameState !== 'playing') return;
    if (isGrounded) {
        if (!isRolling) triggerRoll();
        else rollQueued = true;
    } else {
        playerVY = Math.min(playerVY, -28);
        rollQueued = true;
    }
}

function triggerJump() {
    isGrounded = false;
    isRolling = false;
    rollTimer = 0;
    jumpQueued = false;
    playerVY = 14.2;
    sfx.play('jump', 0.5);
    playPlayerAnim('jump', 0.04);
    if (guardActions['Guard_jump']) playGuardAnim('Guard_jump', 0.08);
    if (guardActions['Dog_jump']) playDogAnim('Dog_jump', 0.08);
}

function triggerRoll() {
    isRolling = true;
    rollTimer = 0.65;
    rollQueued = false;
    sfx.play('roll', 0.5);
    playPlayerAnim('roll', 0.04);
    spawnBurst(playerX, playerY + 0.15, playerZ, 0xd8e2ec, 5, 0.9);
}

function isInteractiveButton(target) {
    return Boolean(target && target.closest && target.closest('button'));
}

function beginGesture(x, y) {
    dragActive = true;
    dragStartX = x;
    dragStartY = y;
    dragTriggered = false;
}

function moveGesture(x, y, threshold = 22) {
    if (!dragActive || dragTriggered || gameState !== 'playing') return;
    const dx = x - dragStartX;
    const dy = y - dragStartY;

    if (Math.abs(dx) >= threshold || Math.abs(dy) >= threshold) {
        dragTriggered = true;
        if (Math.abs(dx) >= Math.abs(dy)) {
            if (dx < 0) handleSwipeLeft();
            else handleSwipeRight();
        } else {
            if (dy < 0) handleSwipeUp();
            else handleSwipeDown();
        }
    }
}

function endGesture(x, y) {
    if (!dragActive) return;
    if (!dragTriggered) moveGesture(x, y, 16);
    dragActive = false;
    dragTriggered = false;
}

container.addEventListener('contextmenu', (e) => e.preventDefault());
container.addEventListener('dragstart', (e) => e.preventDefault());

if (window.PointerEvent) {
    container.addEventListener('pointerdown', (e) => {
        if (isInteractiveButton(e.target)) return;
        beginGesture(e.clientX, e.clientY);
    });
    container.addEventListener('pointermove', (e) => {
        if (!dragActive) return;
        moveGesture(e.clientX, e.clientY, 22);
    });
    container.addEventListener('pointerup', (e) => endGesture(e.clientX, e.clientY));
    container.addEventListener('pointercancel', () => { dragActive = false; dragTriggered = false; });
}

container.addEventListener('touchstart', (e) => {
    if (isInteractiveButton(e.target) || e.touches.length === 0) return;
    if (gameState === 'playing') e.preventDefault();
    if (!window.PointerEvent) beginGesture(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: false });

container.addEventListener('touchmove', (e) => {
    if (gameState === 'playing') e.preventDefault();
    if (!window.PointerEvent && e.touches.length > 0) {
        moveGesture(e.touches[0].clientX, e.touches[0].clientY, 22);
    }
}, { passive: false });

container.addEventListener('touchend', (e) => {
    if (!window.PointerEvent && e.changedTouches.length > 0) {
        endGesture(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
    }
}, { passive: true });

window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (gameState === 'menu' && (e.key === ' ' || e.key === 'Enter')) {
        startGame();
        return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') handleSwipeLeft();
    else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') handleSwipeRight();
    else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W' || e.key === ' ') handleSwipeUp();
    else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') handleSwipeDown();
});

// ============================================================================
// Game Flow & Visual Feedback
// ============================================================================
function showFlash(type) {
    screenFlash.className = type;
    clearTimeout(showFlash._t);
    showFlash._t = setTimeout(() => { screenFlash.className = ''; }, 160);
}

function spawnPopup(text, type) {
    const el = document.createElement('div');
    el.className = `delta-popup ${type}`;
    el.textContent = text;
    const rect = runnerBalanceWrap.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    el.style.left = `${rect.left - cRect.left + rect.width * 0.5 + (Math.random() * 40 - 20)}px`;
    el.style.top = `${rect.top - cRect.top - 10}px`;
    popupsLayer.appendChild(el);
    setTimeout(() => el.remove(), 860);
}

function updateBalanceUI(pop = false, danger = false) {
    scoreEl.textContent = formatRubles(balance);
    runnerBalanceEl.classList.toggle('danger', danger);
    if (pop) {
        runnerBalanceEl.classList.remove('pop-up');
        void runnerBalanceEl.offsetWidth;
        runnerBalanceEl.classList.add('pop-up');
    }
    if (balance > peakBalance) peakBalance = balance;
    if (balance > bestRecord) {
        bestRecord = balance;
        localStorage.setItem('subway_cash_best', String(bestRecord));
        bestBalanceEl.textContent = `${formatRubles(bestRecord)} ₽`;
    }
}

function resetWorld() {
    while (worldGroup.children.length > 0) {
        worldGroup.remove(worldGroup.children[0]);
    }
    while (particlesGroup.children.length > 0) {
        particlesGroup.remove(particlesGroup.children[0]);
    }
    roadChunks = [];
    obstacles = [];
    pickups = [];
    particles = [];
    nextChunkZ = -ROAD_STEP;
    chunkCounter = 0;
    biomeIndex = 0;
    biomeTileIndex = 0;

    balance = START_BALANCE;
    peakBalance = START_BALANCE;
    distanceMeters = 0;
    speed = 14.0;
    targetLane = 1;
    prevLane = 1;
    playerX = 0;
    playerY = 0;
    playerZ = 0;
    playerVY = 0;
    isGrounded = true;
    isRolling = false;
    rollTimer = 0;
    jumpQueued = false;
    rollQueued = false;
    stumbleTimer = 0;
    guardDistance = 2.4;
    invulnTimer = 0;
    leanAngle = 0;
    doubleTimer = 0;
    camShake = 0;

    if (playerRoot) {
        playerRoot.position.set(0, 0, 0);
        playerRoot.rotation.set(0, 0, 0);
    }
    if (guardRoot) guardRoot.position.set(0, 0, -2.4);

    for (let i = 0; i < 11; i++) {
        spawnRoadTile(nextChunkZ, i >= 2);
        nextChunkZ += ROAD_STEP;
    }

    updateBalanceUI(false, false);
}

function startGame() {
    sfx.unlock();
    sfx.play('guardStart', 0.55);
    sfx.startMusic();
    resetWorld();
    gameState = 'playing';
    camBlend = 0;
    startScreen.classList.add('hidden');
    gameOverScreen.classList.add('hidden');
    hudEl.classList.remove('hidden');
    distancePill.classList.remove('hidden');
    runnerBalanceWrap.classList.remove('hidden');
    guardMeterEl.classList.remove('hidden');
    playPlayerAnim(playerActions['introRun'] ? 'introRun' : 'run', 0.08);
    playGuardAnim('Guard_Run', 0.1);
    playDogAnim('Dog_Run', 0.1);
}

function triggerGameOver(reasonText, titleText, deathAnim = 'caught') {
    if (gameState === 'gameover') return;
    gameState = 'gameover';
    camShake = 0.45;
    sfx.play('crash', 0.7);
    sfx.play('guardClose', 0.65);
    sfx.stopMusic();

    spawnBurst(playerX, playerY + 1.0, playerZ, 0xffd43b, 14, 2.5);
    playPlayerAnim(deathAnim, 0.08);
    playGuardAnim('catch_1', 0.08);
    playDogAnim('catch', 0.08);

    document.getElementById('gameover-reason').textContent = reasonText;
    document.getElementById('gameover-title').textContent = titleText;
    document.getElementById('final-score').textContent = `${formatRubles(balance)} ₽`;
    document.getElementById('peak-score').textContent = `${formatRubles(peakBalance)} ₽`;
    document.getElementById('final-distance').textContent = `${Math.floor(distanceMeters)} м`;

    setTimeout(() => {
        if (gameState === 'gameover') {
            gameOverScreen.classList.remove('hidden');
        }
    }, 620);
}

document.getElementById('start-btn').addEventListener('click', startGame);
document.getElementById('restart-btn').addEventListener('click', startGame);

// ============================================================================
// Main Simulation & Render Loop
// ============================================================================
const clock = new THREE.Clock();
const projVec = new THREE.Vector3();

function updateCurve(dt) {
    curveState.timer += dt;
    if (curveState.timer >= curveState.nextSwitch) {
        curveState.timer = 0;
        curveState.nextSwitch = 4.5 + Math.random() * 4;
        curveState.targetX = (Math.random() > 0.5 ? 1 : -1) * (0.0004 + Math.random() * 0.0011);
        curveState.targetY = -(0.0002 + Math.random() * 0.0005);
    }
    curveState.curX += (curveState.targetX - curveState.curX) * Math.min(1, dt * 0.7);
    curveState.curY += (curveState.targetY - curveState.curY) * Math.min(1, dt * 0.7);
    curveUniforms.uBendX.value = curveState.curX;
    curveUniforms.uBendY.value = curveState.curY;
}

function getSupportYAt(laneIdx, z) {
    let support = 0;
    for (const obs of obstacles) {
        if (obs.lane !== laneIdx) continue;
        if (z < obs.zMin || z > obs.zMax) continue;
        if (obs.kind === 'train') {
            if (playerY >= obs.topY - 0.65) {
                support = Math.max(support, obs.topY);
            }
        } else if (obs.kind === 'ramp') {
            const t = THREE.MathUtils.clamp((z - obs.zMin) / (obs.zMax - obs.zMin), 0, 1);
            support = Math.max(support, t * obs.topY);
        }
    }
    return support;
}

function updateMovingTrains(dt) {
    for (const obs of obstacles) {
        if (!obs.isMoving) continue;
        const delta = obs.speedZ * dt;
        obs.zMin += delta;
        obs.zMax += delta;
        obs.mesh.position.z += delta;
    }
}

function triggerStumble(reason, sideAnim = 'stumble_low') {
    invulnTimer = 0.5;
    stumbleTimer = 0.22;
    camShake = 0.25;
    playPlayerAnim(sideAnim, 0.05);
    playGuardAnim('Guard_grap after', 0.08);
    playDogAnim('Dog_Fast Run', 0.08);
    sfx.play('crash', 0.38);
    showFlash('bad');

    if (guardDistance <= 1.85) {
        triggerGameOver('ДОГНАЛ ОХРАННИК', reason, 'caught');
        return true;
    }
    guardDistance = 1.2;
    sfx.play('guardClose', 0.55);
    return false;
}

function updatePlayer(dt) {
    const prevZ = playerZ;
    const prevX = playerX;

    const dz = speed * dt;
    playerZ += dz;
    distanceMeters += dz;
    speed = Math.min(26.5, speed + dt * 0.16);
    if (playerMixer) {
        playerMixer.timeScale = 0.95 + (speed - 14.0) * 0.025;
    }

    const desiredX = LANES[targetLane];
    const diffX = desiredX - playerX;
    playerX += diffX * Math.min(1, dt * 15.5);

    // Bank/lean smoothly toward lane-change direction (like original Subway Surfers)
    const targetLean = THREE.MathUtils.clamp(-diffX * 0.18, -0.26, 0.26);
    leanAngle += (targetLean - leanAngle) * Math.min(1, dt * 14);
    playerRoot.rotation.z = leanAngle;

    if (isRolling) {
        rollTimer -= dt;
        if (rollTimer <= 0) {
            isRolling = false;
            if (rollQueued && isGrounded) {
                triggerRoll();
            } else if (isGrounded) {
                playPlayerAnim('run', 0.08);
            }
        }
    }
    if (stumbleTimer > 0) stumbleTimer -= dt;
    if (invulnTimer > 0) invulnTimer -= dt;
    if (doubleTimer > 0) doubleTimer = Math.max(0, doubleTimer - dt);

    const supportY = getSupportYAt(targetLane, playerZ);
    if (!isGrounded || playerY > supportY + 0.02) {
        playerVY -= 36.0 * dt;
        playerY += playerVY * dt;
        if (playerY <= supportY) {
            const impactVY = playerVY;
            playerY = supportY;
            playerVY = 0;
            isGrounded = true;
            if (impactVY < -8) {
                spawnBurst(playerX, playerY + 0.12, playerZ, 0xe8eff5, 4, 0.7);
            }
            if (rollQueued) {
                triggerRoll();
            } else if (jumpQueued) {
                triggerJump();
            } else {
                playPlayerAnim(playerActions['landing'] ? 'landing' : 'run', 0.04);
            }
        }
    } else {
        playerY = supportY;
        playerVY = 0;
        isGrounded = true;
    }

    playerRoot.position.set(playerX, playerY, playerZ);

    guardDistance = Math.min(4.0, guardDistance + dt * 0.22);
    const gx = guardRoot.position.x + (playerX - guardRoot.position.x) * Math.min(1, dt * 7.5);
    const gy = guardRoot.position.y + (playerY - guardRoot.position.y) * Math.min(1, dt * 8.5);
    guardRoot.position.set(gx, gy, playerZ - guardDistance);

    // Obstacles collision (PlayerCollision.cs rules)
    for (const obs of obstacles) {
        if (obs.hit || obs.kind === 'ramp') continue;
        if (playerZ < obs.zMin - 0.35 || playerZ > obs.zMax + 0.35) continue;

        const laneCenter = LANES[obs.lane];
        const dx = Math.abs(playerX - laneCenter);

        if (obs.kind === 'train') {
            if (dx < 0.85 && playerY < obs.topY - 0.55) {
                const wasInFront = prevZ <= obs.zMin + 0.55 && Math.abs(prevX - laneCenter) < 0.95;
                if (wasInFront || (obs.isMoving && Math.abs(prevX - laneCenter) < 0.85)) {
                    const anim = obs.isMoving ? 'death_movingTrain' : 'caught';
                    triggerGameOver(
                        obs.isMoving ? 'ВСТРЕЧНЫЙ ПОЕЗД' : 'СТОЛКНОВЕНИЕ С ПОЕЗДОМ',
                        'ВРЕЗАЛСЯ В ПОЕЗД!',
                        anim
                    );
                    return;
                } else if (invulnTimer <= 0) {
                    obs.hit = true;
                    const sideAnim = targetLane > prevLane ? 'stumbleSideRight' : 'stumbleSideLeft';
                    targetLane = prevLane;
                    if (triggerStumble('ПОЙМАН НА ОШИБКЕ!', sideAnim)) return;
                }
            }
        } else if (dx < 0.72) {
            if (obs.kind === 'wall') {
                obs.hit = true;
                triggerGameOver('СТЕНА ТУННЕЛЯ', 'ВРЕЗАЛСЯ В СТЕНУ!', 'caught');
                return;
            } else if (obs.kind === 'blocker_jump' || obs.kind === 'blocker_standard') {
                if (playerY < 1.15) {
                    obs.hit = true;
                    if (obs.kind === 'blocker_jump' && playerY > 0.72 && invulnTimer <= 0) {
                        if (triggerStumble('СПОТКНУЛСЯ О БАРЬЕР!', 'stumble')) return;
                    } else {
                        triggerGameOver('ПРЕПЯТСТВИЕ НА ПУТЯХ', 'СБИТ БАРЬЕРОМ!', 'death_lower');
                        return;
                    }
                }
            } else if (obs.kind === 'blocker_roll') {
                if (!isRolling && playerY < 2.25) {
                    obs.hit = true;
                    triggerGameOver('ВЫСОКИЙ БАРЬЕР', 'НУЖЕН БЫЛ ПОДКАТ!', 'death_upper');
                    return;
                }
            }
        }
    }

    // Pickups bobbing, spin & collection
    const tNow = clock.elapsedTime;
    for (const p of pickups) {
        if (p.collected) continue;
        p.mesh.position.y = p.baseY + Math.sin(tNow * 3.8 + p.phase) * 0.08;
        if (p.spinTarget) p.spinTarget.rotation.y += dt * 3.4;

        const dx = Math.abs(p.mesh.position.x - playerX);
        const dy = Math.abs(p.mesh.position.y - (playerY + (isRolling ? 0.45 : 0.85)));
        const dzDist = Math.abs(p.mesh.position.z - playerZ);

        if (dx < 0.95 && dy < 1.15 && dzDist < 1.05) {
            p.collected = true;
            p.mesh.visible = false;
            handlePickup(p);
        }
    }
}

function handlePickup(p) {
    if (p.op === 'add') {
        const mult = doubleTimer > 0 ? 2 : 1;
        const gained = p.value * mult;
        balance += gained;
        sfx.play('coin', 0.42);
        spawnBurst(p.mesh.position.x, p.mesh.position.y + 0.2, p.mesh.position.z, mult > 1 ? 0xffd43b : 0x4dff88, 7, 1.5);
        updateBalanceUI(true, false);
        spawnPopup(`+${formatRubles(gained)} ₽`, mult > 1 ? 'gold' : 'good');
        if (gained >= 500) showFlash('good');
    } else if (p.op === 'mul') {
        balance = balance > 0 ? balance * 2 : 1000;
        doubleTimer = 8.0;
        sfx.play('swap', 0.7);
        spawnBurst(p.mesh.position.x, p.mesh.position.y + 0.3, p.mesh.position.z, 0xffe040, 12, 2.0);
        updateBalanceUI(true, false);
        spawnPopup(balance === 1000 ? '+1,000 ₽ · 2X!' : '2X КЭШ!', 'gold');
        showFlash('gold');
    } else if (p.op === 'sub') {
        balance = Math.max(0, balance - p.value);
        camShake = 0.18;
        sfx.play('crash', 0.42);
        showFlash('bad');
        spawnBurst(p.mesh.position.x, p.mesh.position.y + 0.2, p.mesh.position.z, 0xff3b4e, 8, 1.6);
        spawnPopup(`-${formatRubles(p.value)} ₽`, 'bad');
        updateBalanceUI(true, true);
    } else if (p.op === 'div') {
        balance = Math.floor(balance / 2);
        camShake = 0.22;
        sfx.play('crash', 0.48);
        showFlash('bad');
        spawnBurst(p.mesh.position.x, p.mesh.position.y + 0.2, p.mesh.position.z, 0xff2238, 10, 1.8);
        spawnPopup('÷2 КЭШ!', 'bad');
        updateBalanceUI(true, true);
    }
}

function recycleWorld() {
    while (nextChunkZ < playerZ + 165) {
        spawnRoadTile(nextChunkZ, true);
        nextChunkZ += ROAD_STEP;
    }

    while (roadChunks.length > 0 && roadChunks[0].zEnd < playerZ - 38) {
        const old = roadChunks.shift();
        worldGroup.remove(old.group);
    }
    obstacles = obstacles.filter(o => {
        if (o.zMax < playerZ - 20) {
            if (o.kind !== 'wall') worldGroup.remove(o.mesh);
            return false;
        }
        return true;
    });
    pickups = pickups.filter(p => {
        if (p.mesh.position.z < playerZ - 14 || p.collected) {
            worldGroup.remove(p.mesh);
            return false;
        }
        return true;
    });
}

function updateHUD() {
    distanceValEl.textContent = `${Math.floor(distanceMeters)} м`;
    multiplierBadge.classList.toggle('hidden', doubleTimer <= 0);
    if (doubleTimer > 0) {
        multiplierBadge.textContent = `2X · ${doubleTimer.toFixed(1)}с`;
    }

    powerupsBar.innerHTML = doubleTimer > 0
        ? `<div class="powerup-pill">⭐ 2X ${Math.ceil(doubleTimer)}с</div>`
        : '';

    const dangerPct = THREE.MathUtils.clamp(((4.0 - guardDistance) / 2.8) * 100, 10, 100);
    guardBarFill.style.width = `${dangerPct}%`;

    projVec.set(playerX, playerY + 1.85, playerZ);
    projVec.project(camera);
    const sx = (projVec.x * 0.5 + 0.5) * container.clientWidth;
    const sy = (-projVec.y * 0.5 + 0.5) * container.clientHeight;
    const halfPad = Math.min(110, container.clientWidth * 0.27);
    runnerBalanceWrap.style.left = `${THREE.MathUtils.clamp(sx, halfPad, container.clientWidth - halfPad)}px`;
    runnerBalanceWrap.style.top = `${THREE.MathUtils.clamp(sy, 84, container.clientHeight - 150)}px`;
}

function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);

    if (playerMixer) playerMixer.update(dt);
    if (guardMixer) guardMixer.update(dt);
    updateParticles(dt);

    if (camShake > 0) camShake = Math.max(0, camShake - dt * 1.4);
    const shakeX = (Math.random() - 0.5) * camShake * 0.45;
    const shakeY = (Math.random() - 0.5) * camShake * 0.45;

    if (gameState === 'playing') {
        camBlend = Math.min(1, camBlend + dt * 3.2);
        updateCurve(dt);
        updateMovingTrains(dt);
        updatePlayer(dt);
        recycleWorld();
        updateHUD();

        // Speed-reactive FOV like original Subway Surfers
        const targetFov = 63 + (speed - 14.0) * 0.35;
        if (Math.abs(camera.fov - targetFov) > 0.05) {
            camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4);
            camera.updateProjectionMatrix();
        }

        const chaseX = playerX * 0.55 + shakeX;
        const chaseY = 3.25 + playerY * 0.76 + shakeY;
        const chaseZ = playerZ - 5.25;

        if (camBlend < 1) {
            const t = 1 - Math.pow(1 - camBlend, 3);
            camera.position.set(
                THREE.MathUtils.lerp(1.15, chaseX, t),
                THREE.MathUtils.lerp(1.85, chaseY, t),
                THREE.MathUtils.lerp(3.2, chaseZ, t)
            );
            camLookAtPos.set(
                THREE.MathUtils.lerp(0, playerX * 0.42, t),
                THREE.MathUtils.lerp(0.95, playerY + 1.25, t),
                THREE.MathUtils.lerp(-4.0, playerZ + 8.5, t)
            );
            camera.lookAt(camLookAtPos);
        } else {
            camera.position.x += (chaseX - camera.position.x) * Math.min(1, dt * 9);
            camera.position.y += (chaseY - camera.position.y) * Math.min(1, dt * 8);
            camera.position.z = chaseZ;
            camera.lookAt(playerX * 0.42, playerY + 1.25, playerZ + 8.5);
        }
    } else if (gameState === 'menu') {
        curveUniforms.uBendX.value = 0.0005;
        curveUniforms.uBendY.value = -0.00025;
        const sway = Math.sin(clock.elapsedTime * 0.8) * 0.22;
        camera.position.set(1.15 + sway, 1.85, 3.2);
        camera.lookAt(0, 0.95, -4.0);
    } else {
        camera.position.x += shakeX;
        camera.position.y += shakeY;
        camera.lookAt(playerX * 0.42, playerY + 1.2, playerZ + 8.0);
    }

    if (skyDome) {
        skyDome.position.set(0, 0, playerZ);
    }

    renderer.render(scene, camera);
}

// ============================================================================
// Boot
// ============================================================================
(async function boot() {
    initThree();
    try {
        await loadAssets();
        resetWorld();
        loadingScreen.classList.add('hidden');
        hudEl.classList.remove('hidden');
        distancePill.classList.add('hidden');
        startScreen.classList.remove('hidden');
        gameState = 'menu';
        playPlayerAnim(playerActions['idlePaint'] ? 'idlePaint' : 'run', 0);
        playGuardAnim(guardActions['Guard_whistle'] ? 'Guard_whistle' : 'Guard_Run', 0);
        playDogAnim('Dog_Run', 0);
        animate();
    } catch (err) {
        console.error(err);
        loaderText.textContent = 'Ошибка загрузки моделей: ' + err.message;
    }
})();
