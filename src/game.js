import * as THREE from 'https://unpkg.com/three@0.152.2/build/three.module.js';

// 游戏核心类：包含赛道管理、玩家、碰撞和计分
export class Game {
  constructor({ canvasContainer }) {
    this.container = canvasContainer || document.body;
    this.clock = new THREE.Clock();

    // 可调参数
    this.baseSpeed = 10; // 默认前进速度（按 W 可加速）
    this.baseBaseSpeed = this.baseSpeed; // 保存初始速度用于阶段调节
    this.sprintMultiplier = 1.8; // 冲刺倍数
    this.gravity = -30; // 重力
    this.jumpBuffer = 0.06; // 落地缓冲时间

    // 三个主要对象
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 2000);
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.container.appendChild(this.renderer.domElement);

    // 状态
    this.running = true;
    this.score = 0;
    this.totalDistance = 0;

    // 相机偏移和跟随平滑系数（相机在玩家后方）
    this.camOffset = new THREE.Vector3(0, 4, 10);
    this.camLerp = 0.08;
    // 用于固定时间步长物理更新（60Hz）
    this._accumulator = 0;
    this._physicsDt = 1 / 60;

    // 赛道生成控制
    this.trackSegments = [];
    this.segmentLength = 14;
    this.spawnAhead = 12;
    this.nextSegmentZ = -10;
    this.trackX = 0; // 当前赛道中心 X 位移，用于弯道
    this.trackWidth = 9; // 赛道宽度（可调整）

    // 输入
    this.input = { forward: 0, right: 0, jump: false, sprint: false };

    // 障碍管理
    this.obstacles = [];
    this.powerups = [];

    // 游戏状态：ready -> playing -> gameOver
    // ready: 等待玩家开始（不计算移动/碰撞）
    // playing: 正常游戏运行
    // gameOver: 游戏结束，显示结算，暂停更新
    this.gameState = 'ready';

    // 初始化场景
    this._setupLights();
    this._setupEnvironment();
    this.player = this._createPlayer();
    this._initTrack();

    // 关卡与道具状态
    this.stage = 1;                 // 当前关卡阶段（1/2/3）
    this.perfectDodgeCount = 0;     // 连续躲避计数
    this.invincible = false;        // 冲刺/无敌状态
    this.invincibleTimer = 0;       // 无敌计时
    // 动画驱动跑步参数
    this.anim = {
      frames: 8,
      baseCycleTime: 0.133, // 133ms per full cycle
      // 各帧位移权重（示意），将被归一化
      frameOffsets: [0.08, 0.12, 0.25, 0.25, 0.12, 0.08, 0.06, 0.04]
    };
    // 预计算偏移归一化系数
    this.anim.offsetSum = this.anim.frameOffsets.reduce((a,b)=>a+b,0);

    // 视觉粒子（脚步尘土、拖影）
    this._particles = [];

    // HUD 速度等级提示元素（动态创建，底部左侧）
    this._speedLevelEl = document.createElement('div');
    this._speedLevelEl.style.position = 'fixed';
    this._speedLevelEl.style.left = '12px';
    this._speedLevelEl.style.bottom = '12px';
    this._speedLevelEl.style.padding = '6px 8px';
    this._speedLevelEl.style.background = 'rgba(0,0,0,0.5)';
    this._speedLevelEl.style.color = '#fff';
    this._speedLevelEl.style.fontFamily = 'sans-serif';
    this._speedLevelEl.style.fontSize = '12px';
    this._speedLevelEl.style.borderRadius = '4px';
    this._speedLevelEl.style.display = 'none';
    document.body.appendChild(this._speedLevelEl);

    // 绑定
    window.addEventListener('resize', () => this.onWindowResize());
  }

  // 启动游戏（从 ready -> playing）
  start() {
    if (this.gameState !== 'ready') return;
    this.gameState = 'playing';
    // 确保分数与距离从 0 开始计算
    this.score = 0; this.totalDistance = 0;
    // 使玩家处于初始可移动状态
    this.player.userData.onGround = true; this.player.userData.fallen = false;
  }

  // ---------- 场景与光照 ----------
  _setupLights() {
    // 环境光
    const ambient = new THREE.AmbientLight(0xffffff, 0.45);
    this.scene.add(ambient);

    // 方向光（带阴影）
    const dir = new THREE.DirectionalLight(0xffffff, 1.0);
    dir.position.set(10, 20, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.camera.left = -60; dir.shadow.camera.right = 60;
    dir.shadow.camera.top = 60; dir.shadow.camera.bottom = -60;
    this.scene.add(dir);
  }

  _setupEnvironment() {
    // 远处雾和背景色
    this.scene.fog = new THREE.FogExp2(0x9fbad6, 0.0012);
    this.renderer.setClearColor(0xa8c6dc);

    // 地面：彩色沥青（PBR-like）
    this.groundMat = new THREE.MeshStandardMaterial({ color: 0x2f2f36, roughness: 0.85, metalness: 0.05 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // 车道线（由长条几何体表示，分段生成时会在每段加入）

    // 天空球：使用简单着色器产生垂直渐变
    const skyGeo = new THREE.SphereGeometry(800, 32, 15);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        topColor: { value: new THREE.Color(0x87c6ff) },
        bottomColor: { value: new THREE.Color(0xfff1d6) }
      },
      vertexShader: `varying vec3 vPos; void main(){ vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 topColor; uniform vec3 bottomColor; varying vec3 vPos; void main(){ float t = (vPos.y + 800.0) / 1600.0; t = clamp(t, 0.0, 1.0); gl_FragColor = vec4(mix(bottomColor, topColor, t), 1.0); }`
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(sky);

    // 低模城市建筑与树木（增加层次），分布在远处
    const buildingMat = new THREE.MeshStandardMaterial({ color: 0x6f899a, roughness: 0.9 });
    for (let i = 0; i < 20; i++) {
      const w = 40 + Math.random() * 80; const h = 30 + Math.random() * 200;
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 20), buildingMat);
      b.position.set((Math.random() - 0.5) * 2000, h / 2, -800 - Math.random() * 600);
      b.material.opacity = 0.85; b.material.transparent = true;
      this.scene.add(b);
    }
    // 低模树（球形和圆柱）
    const treeMat = new THREE.MeshStandardMaterial({ color: 0x1f6b2b, roughness: 0.9 });
    for (let i = 0; i < 30; i++) {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 3, 6), new THREE.MeshStandardMaterial({ color: 0x5b3b1f }));
      const crown = new THREE.Mesh(new THREE.SphereGeometry(2.4, 8, 6), treeMat);
      const x = (Math.random() - 0.5) * 1600; const z = -400 - Math.random() * 800;
      trunk.position.set(x, 1.5, z); crown.position.set(x, 3.2, z);
      this.scene.add(trunk); this.scene.add(crown);
    }

    // 路灯点光源（在后续护栏生成处同时会添加小发光体）
  }

  // ---------- 玩家 ----------
  _createPlayer() {
    // 使用 group 构造更具比例感的人形（球头、胶囊身体、四肢带关节）
    const g = new THREE.Group();
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2b6cff, roughness: 0.7 });
    const limbMat = new THREE.MeshStandardMaterial({ color: 0x999999, roughness: 0.8 });
    const decorMat = new THREE.MeshStandardMaterial({ color: 0xdd3333, roughness: 0.7 });

    // 头部：球体（稍大）
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.4, 16, 12), headMat);
    head.position.set(0, 2.35, 0); head.castShadow = true; g.add(head);
    // 眼睛
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), eyeMat); eyeL.position.set(-0.12, 2.4, 0.36); g.add(eyeL);
    const eyeR = eyeL.clone(); eyeR.position.x = 0.12; g.add(eyeR);
    // 嘴巴（小半圆柱）
    const mouth = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.04, 8, 1, false, 0, Math.PI), new THREE.MeshStandardMaterial({ color: 0xdd4444 }));
    mouth.rotation.x = Math.PI / 2; mouth.position.set(0, 2.2, 0.35); g.add(mouth);

    // 胶囊式身体（圆柱 + 两端半球），比例更修长，比例约为 1:2
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 1.2, 12), bodyMat);
    torso.position.y = 1.4; torso.castShadow = true; g.add(torso);
    const topSphere = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), bodyMat); topSphere.position.y = 2.0; g.add(topSphere);
    const bottomSphere = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), bodyMat); bottomSphere.position.y = 0.8; g.add(bottomSphere);

    // 腰带（细圆柱）
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.06, 12), new THREE.MeshStandardMaterial({ color: 0xffcc00 }));
    belt.position.y = 1.25; belt.rotation.x = Math.PI / 2; g.add(belt);

    // 背包（小立方体）
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.44, 0.12), new THREE.MeshStandardMaterial({ color: 0x884422 }));
    pack.position.set(0, 1.45, -0.22); g.add(pack);

    // 四肢：关节球 + 圆柱（腿略长于手臂，脚部粗一点）
    const shoulderL = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), limbMat); shoulderL.position.set(-0.38, 1.75, 0); g.add(shoulderL);
    const shoulderR = shoulderL.clone(); shoulderR.position.x = 0.38; g.add(shoulderR);
    const armL = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.7, 8), limbMat); armL.position.set(-0.38, 1.2, 0); g.add(armL);
    const armR = armL.clone(); armR.position.x = 0.38; g.add(armR);

    const hipL = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), limbMat); hipL.position.set(-0.18, 0.7, 0); g.add(hipL);
    const hipR = hipL.clone(); hipR.position.x = 0.18; g.add(hipR);
    const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.05, 8), limbMat); legL.position.set(-0.18, -0.05, 0); g.add(legL);
    const legR = legL.clone(); legR.position.x = 0.18; g.add(legR);
    // 脚（轻微加粗）
    const footL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.06, 0.28), new THREE.MeshStandardMaterial({ color: 0x333333 })); footL.position.set(-0.18, -0.55, 0.06); g.add(footL);
    const footR = footL.clone(); footR.position.x = 0.18; g.add(footR);

    // 保存引用用于碰撞体与动画
    g.userData = {
      torso, head,
      armL, armR, legL, legR,
      velocityY: 0,
      onGround: true,
      jumpVelocity: 10.6,
      forwardSpeed: 0,
      fallen: false,
      runCycle: 0
    };

    // 碰撞体设置（脚底薄盒 + 身体胶囊近似）
    this.playerCollider = {
      footBox: { halfX: 0.28, halfY: 0.1, halfZ: 0.36 }, // 脚底薄盒子
      footOffsetY: 0.08,
      bodyRadius: 0.34,
      bodyOffsetY: 1.05,
      bodyCapsuleHalfHeight: 0.28
    };

    // 初始离地高度设为 0.3 单位，防止开局穿模
    g.position.set(0, 0.3, 0);
    this.scene.add(g);
    return g;
  }

  // ---------- 赛道与障碍 ----------
  _initTrack() {
    // 清理
    this.trackSegments.forEach(s => { this.scene.remove(s.mesh); });
    this.obstacles.forEach(o => { this.scene.remove(o.mesh); });
    this.trackSegments = []; this.obstacles = [];
    this.nextSegmentZ = -10; this.trackX = 0; this.totalDistance = 0;

    // 预生成若干段。为避免开局碰撞，前几段不生成障碍。
    const safeSegs = Math.ceil(30 / this.segmentLength); // 保证至少 30 单位无障碍（可调整）
    for (let i = 0; i < this.spawnAhead; i++) {
      const allowObstacles = (i >= safeSegs);
      this._spawnSegment(allowObstacles);
    }
  }

  // 生成下一段赛道：包含直道/弯道/台阶/障碍随机
  // allowObstacles: 是否允许在本段生成障碍（用于开局保护）
  _spawnSegment(allowObstacles = true) {
    const segLen = this.segmentLength;
    // 随机决定弯道或台阶
    const curve = (Math.random() - 0.5) * 0.8; // 每段轻微曲率
    this.trackX += curve; // 更新赛道中心X

    const heightVariation = (Math.random() < 0.12) ? (0.4 + Math.random() * 0.6) : 0; // 台阶高度

    // 使用可配置的赛道宽度，几何体宽度 = trackWidth
    const geo = new THREE.BoxGeometry(this.trackWidth, 0.5 + heightVariation, segLen);
    const loader = new THREE.TextureLoader();
    const mat = new THREE.MeshStandardMaterial({ map: loader.load('./assets/asphalt.svg'), roughness: 1.0 });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(this.trackX, 0.25 + heightVariation / 2, this.nextSegmentZ - segLen / 2);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.scene.add(mesh);

    // 赛道边缘护栏（连续栏杆 + 发光警示灯）
    const halfW = this.trackWidth / 2;
    const railMat = new THREE.MeshStandardMaterial({ color: 0x888b90, metalness: 0.6, roughness: 0.3 });
    const rail = new THREE.Mesh(new THREE.BoxGeometry(this.trackWidth + 0.6, 0.14 + heightVariation, 0.12), railMat);
    rail.position.set(this.trackX, 0.32 + heightVariation / 2, mesh.position.z);
    rail.receiveShadow = true; rail.castShadow = true; this.scene.add(rail);
    // 护栏上小警示灯（发光点）
    const postMat = new THREE.MeshStandardMaterial({ color: 0x222222 });
    const bulbMat = new THREE.MeshStandardMaterial({ color: 0xffcc33, emissive: 0xff9933, emissiveIntensity: 0.8 });
    const postCount = Math.max(4, Math.floor(segLen / 3));
    for (let i = 0; i < postCount; i++) {
      const zpos = mesh.position.z - segLen / 2 + (i + 0.5) * (segLen / postCount);
      const postL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.5 + heightVariation, 0.12), postMat);
      const postR = postL.clone();
      postL.position.set(this.trackX - halfW - 0.18, 0.25 + heightVariation / 2, zpos);
      postR.position.set(this.trackX + halfW + 0.18, 0.25 + heightVariation / 2, zpos);
      postL.receiveShadow = postR.receiveShadow = true; postL.castShadow = postR.castShadow = false;
      this.scene.add(postL); this.scene.add(postR);
      const bulbL = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 4), bulbMat);
      const bulbR = bulbL.clone(); bulbL.position.set(postL.position.x, postL.position.y + 0.26, postL.position.z);
      bulbR.position.set(postR.position.x, postR.position.y + 0.26, postR.position.z);
      this.scene.add(bulbL); this.scene.add(bulbR);
      // 小点光源加强氛围（低能耗）
      const pl = new THREE.PointLight(0xffcc88, 0.2, 6); pl.position.copy(bulbL.position); this.scene.add(pl);
      const pr = new THREE.PointLight(0xffcc88, 0.2, 6); pr.position.copy(bulbR.position); this.scene.add(pr);
    }
    // 车道中间薄条纹（更明显的白色车道线）
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.02, segLen * 0.9), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }));
    stripe.position.set(this.trackX, 0.26 + heightVariation / 2, mesh.position.z);
    this.scene.add(stripe);

    // 随机障碍：多种形状。若 allowObstacles 为 false 则本段不生成障碍（用于开局安全段）。
    const baseDensity = 0.12; // 初始密度较低
    const density = allowObstacles ? (baseDensity + Math.min(0.5, this.totalDistance / 2000)) : 0;
    if (Math.random() < density) {
      const choice = Math.random();
      const group = new THREE.Group();
      // 木箱（立方体 + 木板纹理）
      if (choice < 0.4) {
        const main = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.9, 1.0), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
        main.castShadow = true; main.receiveShadow = false; group.add(main);
        // 木板条纹
        const plankMat = new THREE.MeshStandardMaterial({ color: 0x6b3f24 });
        for (let i = -1; i <= 1; i++) {
          const p = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.06, 0.12), plankMat);
          p.position.set(0, -0.35 + i * 0.18, 0.46); group.add(p);
          const p2 = p.clone(); p2.position.z = -0.46; group.add(p2);
        }
      }
      // 路障
      else if (choice < 0.75) {
        const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0x444444 }));
        base.position.y = 0.2; base.castShadow = true; group.add(base);
        const bar1 = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.12, 0.08), new THREE.MeshStandardMaterial({ color: 0xffffff }));
        bar1.position.y = 0.34; bar1.position.z = 0.05; group.add(bar1);
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.08), new THREE.MeshStandardMaterial({ color: 0xdd3333 }));
        stripe.position.set(-0.28, 0.34, 0.05); group.add(stripe);
      }
      // 台阶（多层）
      else {
        const stepCount = 2 + Math.floor(Math.random() * 2);
        for (let i = 0; i < stepCount; i++) {
          const sGeo = new THREE.BoxGeometry(1.0, 0.18, 0.8 - i * 0.08);
          const sMat = new THREE.MeshStandardMaterial({ color: 0x777777 });
          const s = new THREE.Mesh(sGeo, sMat);
          s.position.y = 0.09 + i * 0.18; s.position.z = -i * 0.06; group.add(s);
        }
      }

      // 放置组合障碍在赛道区域随机 X
      const x = this.trackX + (Math.random() - 0.5) * (this.trackWidth - 1.2);
      const z = mesh.position.z - Math.random() * segLen * 0.6;
      group.position.set(x, 0.45, z);
      // 如处于高级阶段，部分障碍设为移动障碍以提高挑战
      if (this.stage >= 3 && Math.random() < 0.28) {
        group.userData.moving = true;
        group.userData.axis = (Math.random() < 0.5) ? 'x' : 'z';
        group.userData.amp = 0.6 + Math.random() * 1.0;
        group.userData.speed = 0.6 + Math.random() * 0.9;
      }
      this.scene.add(group);
      this.obstacles.push({ mesh: group, removed: false });
    }

    // 小概率生成冲刺道具（仅当允许障碍时）
    if (allowObstacles && Math.random() < 0.06) {
      const puGeo = new THREE.TorusGeometry(0.28, 0.08, 10, 20);
      const puMat = new THREE.MeshStandardMaterial({ color: 0xffcc33, emissive: 0xff9933, emissiveIntensity: 0.6 });
      const pu = new THREE.Mesh(puGeo, puMat);
      const px = this.trackX + (Math.random() - 0.5) * (this.trackWidth - 1.2);
      const pz = mesh.position.z - Math.random() * segLen * 0.6;
      pu.position.set(px, 0.6, pz);
      pu.rotation.x = Math.PI / 2;
      pu.castShadow = false; pu.receiveShadow = false;
      this.scene.add(pu);
      this.powerups.push({ mesh: pu, collected: false });
    }

    this.trackSegments.push({ mesh, z: mesh.position.z });
    this.nextSegmentZ -= segLen;
  }

  // ---------- 更新与渲染 ----------
  update() {
    const frameDt = this.clock.getDelta();
    // 如果处于非 playing 状态，则只渲染场景但不更新游戏逻辑（ready 或 gameOver）
    if (this.gameState !== 'playing') {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    // 固定时间步长物理（60Hz）：累积时间并多次执行 _step
    this._accumulator += frameDt;
    let steps = 0;
    while (this._accumulator >= this._physicsDt && steps < 5) {
      this._step(this._physicsDt);
      this._accumulator -= this._physicsDt;
      steps++;
    }

    // 渲染与相机平滑跟随（使用基于时间常数的缓动，约 0.1s）
    const dt = frameDt;

    // 在 _step 中处理物理：此处保留空白（渲染后续）
    // 无操作

    // 生成新段：确保在玩家前方始终有足够段数
    while (this.nextSegmentZ > this.player.position.z - this.spawnAhead * this.segmentLength) this._spawnSegment();

    // 清理通过的段和障碍（基于 player.position.z，相对坐标）
    this._cleanupPassedObjects();

    // 道具拾取检测：当玩家接近道具则触发无敌冲刺效果
    if (this.powerups && this.powerups.length) {
      for (let i = this.powerups.length - 1; i >= 0; i--) {
        const pu = this.powerups[i];
        if (!pu || !pu.mesh) continue;
        const distSq = pu.mesh.position.distanceToSquared(this.player.position);
        if (distSq < 0.8 * 0.8) {
          // 拾取
          pu.collected = true;
          this.scene.remove(pu.mesh);
          this.powerups.splice(i, 1);
          // 触发无敌冲刺（5 秒）
          this.invincible = true;
          this.invincibleTimer = 5.0;
          this.perfectDodgeCount = 0; // 重置连击
          if (this.onPowerup) this.onPowerup();
        }
      }
    }

    // 碰撞检测（仅在 playing 时执行）
    this._checkCollisions();

    // 相机跟随：目标为玩家位置加上偏移
    const target = new THREE.Vector3(this.player.position.x, this.player.position.y, this.player.position.z);
    const desired = new THREE.Vector3().copy(target).add(this.camOffset);
    // 平滑跟随，时间常数改为 0.2s（相机缓慢跟随，减少抖动）
    const lerpFactor = 1 - Math.exp(- (frameDt || 0.016) / 0.2);
    this.camera.position.lerp(desired, lerpFactor);

    // 视角防穿透：若从玩家到相机之间有遮挡，将相机拉近到遮挡前方一点，保证视线清晰
    const occluders = [];
    this.obstacles.forEach(o => { if (o.mesh) occluders.push(o.mesh); });
    this.trackSegments.forEach(s => { if (s.mesh) occluders.push(s.mesh); });
    if (this.powerups) this.powerups.forEach(p => { if (p.mesh) occluders.push(p.mesh); });
    const from = new THREE.Vector3().copy(target).add(new THREE.Vector3(0, 1.0, 0)); // 从角色头部向外检测
    const dir = new THREE.Vector3().subVectors(this.camera.position, from).normalize();
    const dist = this.camera.position.distanceTo(from);
    const ray = new THREE.Raycaster(from, dir, 0.2, dist - 0.2);
    const hits = ray.intersectObjects(occluders, true);
    if (hits && hits.length) {
      const hit = hits[0];
      // 将相机置于命中点与玩家之间，向玩家方向后移 0.5 单位，避免穿透
      const safePos = new THREE.Vector3().copy(hit.point).add(dir.multiplyScalar(-0.5));
      this.camera.position.lerp(safePos, 0.8);
    }

    // 视角固定看向玩家后方（锁定俯仰），仅水平偏移由 camOffset 控制
    this.camera.lookAt(target.x, target.y + 1.0, target.z - 6);

    // 冲刺时平滑调整相机 FOV 增强速度感（不会影响核心跟随逻辑）
    if (this.invincible) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 75, 0.08);
      this.camera.updateProjectionMatrix();
    } else {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 60, 0.06);
      this.camera.updateProjectionMatrix();
    }

    // 渲染
    this.renderer.render(this.scene, this.camera);
  }

  // 更新关卡阶段，根据分数或距离切换阶段并触发回调
  _updateStage() {
    const prev = this.stage;
    if (this.score < 500) this.stage = 1;
    else if (this.score < 1500) this.stage = 2;
    else this.stage = 3;

    if (this.stage !== prev) {
      // 阶段变化处理：速度、地面颜色、提示回调
      if (this.stage === 1) {
        this.baseSpeed = this.baseBaseSpeed;
        if (this.groundMat) this.groundMat.color && (this.groundMat.color.set('#4b6b3f'));
      } else if (this.stage === 2) {
        this.baseSpeed = this.baseBaseSpeed * 1.4;
        if (this.groundMat) this.groundMat.color && (this.groundMat.color.set('#c8a84a'));
      } else if (this.stage === 3) {
        this.baseSpeed = this.baseBaseSpeed * 2.0;
        if (this.groundMat) this.groundMat.color && (this.groundMat.color.set('#8b2b2b'));
      }
      if (this.onStageChange) this.onStageChange(this.stage);
    }
  }

  // 单步物理更新（以固定 dt 运行，60Hz）
  _step(dt) {
    // 更新无敌计时（道具触发）
    if (this.invincible) {
      this.invincibleTimer -= dt;
      if (this.invincibleTimer <= 0) {
        this.invincible = false;
        this.invincibleTimer = 0;
        if (this.onInvincibleEnd) this.onInvincibleEnd();
      }
    }

    // 先计算前进速度基数（供动画驱动位移参考）
    const wantForward = this.input.forward > 0;
    const base = this.baseSpeed + Math.min(10, this.totalDistance / 250);
    const rawSpeed = wantForward ? base * (this.input.sprint ? this.sprintMultiplier : 1) : 0;
    const minMoveSpeed = 0.05;
    const speed = (wantForward && rawSpeed > 0) ? Math.max(rawSpeed, minMoveSpeed) : 0;
    this.player.userData.forwardSpeed = speed;

    // 动画驱动位移：根据当前速度调整循环周期，使用帧权重决定瞬时位移比例
    const ud = this.player.userData;
    // 计算当前 cycleTime（速度越大周期越短），保底系数避免过快
    const speedFactor = Math.max(0.4, speed / Math.max(1, this.baseSpeed));
    const cycleTime = this.anim.baseCycleTime / speedFactor;
    // runCycle 用作相位驱动，保持与动画一致
    ud.animTime = (ud.animTime || 0) + dt;
    const phase = (ud.animTime % cycleTime) / cycleTime; // 0..1
    const frameF = Math.floor(phase * this.anim.frames);
    // 每帧权重归一化
    const weight = this.anim.frameOffsets[frameF % this.anim.frames] / this.anim.offsetSum;
    // 位移量 = speed * dt * (weight * frames) 保证平均位移为 speed*dt
    const multiplier = weight * this.anim.frames;
    // 如果在移动状态则由动画驱动位移
    if (speed > 0) {
      // 启动/终止缓冲处理
      // 启动：如果刚开始移动，进行短暂预备（蓄力）
      if (!ud._wasMoving) {
        ud._preparing = true; ud._prepTime = 0; ud._wasMoving = true;
      }
      if (ud._preparing) {
        ud._prepTime += dt;
        const prepDur = Math.min(0.12, cycleTime * 3 / this.anim.frames); // 3 帧的预备
        const prepRatio = Math.min(1, ud._prepTime / prepDur);
        // 预备期间位移受限（小步）
        const prepMult = 0.12 + 0.88 * prepRatio;
        this.player.position.z -= speed * dt * multiplier * prepMult;
        if (prepRatio >= 1) ud._preparing = false;
      } else {
        // 正常按动画位移
        this.player.position.z -= speed * dt * multiplier;
      }
      this.totalDistance += speed * dt;
      this.score = Math.floor(this.totalDistance);
      this._updateStage();
    } else {
      // 停止缓冲：保持短暂动画过渡
      if (ud._wasMoving) {
        ud._stopTime = (ud._stopTime || 0) + dt;
        const stopDur = Math.min(0.08, cycleTime * 2 / this.anim.frames); // 2 帧缓冲
        const stopRatio = Math.min(1, ud._stopTime / stopDur);
        const stopMult = 1 - stopRatio; // 逐步减少
        this.player.position.z -= (this.baseSpeed * 0.2) * dt * multiplier * stopMult;
        if (stopRatio >= 1) {
          ud._wasMoving = false; ud._stopTime = 0; ud.animTime = 0;
        }
      }

      // 跑步中跳跃触发：仅在腾空帧允许更高的跑跳
      // 腾空帧定义为帧索引 2-3（0-based）对应帧3-4
      ud._jumpFromRun = false;
      const airborneFrames = [2,3];
      if (this.input.jump && ud.onGround && airborneFrames.includes(frameF) && !ud._jumpConsumed) {
        ud._jumpFromRun = true; ud._jumpConsumed = true;
      }
      if (!this.input.jump) ud._jumpConsumed = false;
    }

    // 更新玩家物理（横向移动 / 跳跃 / 动画/肢体摆动），肢体摆动以 ud.animTime 相位为准
    this._updatePlayer(dt);

    // 优先处理脚底薄盒与赛道的碰撞，防止脚穿模
    this._resolveFootGroundCollision();

    // 生成新段：确保在玩家前方始终有足够段数
    while (this.nextSegmentZ > this.player.position.z - this.spawnAhead * this.segmentLength) this._spawnSegment();

    // 碰撞检测（仅在 playing 时执行）
    this._checkCollisions();

    // 更新移动障碍的位置（若有）
    for (let o of this.obstacles) {
      if (!o.mesh || !o.mesh.userData) continue;
      const ud = o.mesh.userData;
      if (ud.moving) {
        const t = (performance.now() / 1000) * ud.speed;
        if (ud.axis === 'x') o.mesh.position.x += Math.sin(t) * ud.amp * dt;
        else o.mesh.position.z += Math.cos(t) * ud.amp * dt;
      }
    }

    // 清理通过的段和障碍（基于 player.position.z，相对坐标）
    this._cleanupPassedObjects();

    // 道具拾取检测
    if (this.powerups && this.powerups.length) {
      for (let i = this.powerups.length - 1; i >= 0; i--) {
        const pu = this.powerups[i];
        if (!pu || !pu.mesh) continue;
        const distSq = pu.mesh.position.distanceToSquared(this.player.position);
        if (distSq < 0.8 * 0.8) {
          pu.collected = true;
          this.scene.remove(pu.mesh);
          this.powerups.splice(i, 1);
          this.invincible = true; this.invincibleTimer = 5.0; this.perfectDodgeCount = 0;
          if (this.onPowerup) this.onPowerup();
        }
      }
    }

    // 粒子更新（脚步灰尘、拖影）
    for (let i = this._particles.length - 1; i >= 0; i--) {
      const p = this._particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        this._particles.splice(i, 1);
      } else {
        // 衰减透明度
        if (p.mesh.material && p.mesh.material.opacity !== undefined) {
          p.mesh.material.opacity = Math.max(0, p.life / p.maxLife);
          p.mesh.material.transparent = true;
        }
      }
    }

    // 速度等级显示：每完成 3 个循环显示一次当前等级
    ud.cycleFrame = Math.floor(((ud.animTime || 0) / (this.anim.baseCycleTime / Math.max(0.4, (this.player.userData.forwardSpeed/Math.max(1,this.baseSpeed))))) * this.anim.frames) % this.anim.frames;
    if (!ud._cycleCounter) ud._cycleCounter = 0;
    // 当帧回到 0 表示完成一个循环
    if (ud._lastFrame !== undefined && ud.cycleFrame < ud._lastFrame) {
      ud._cycleCounter++;
      if (ud._cycleCounter % 3 === 0) {
        // 计算等级
        const s = this.player.userData.forwardSpeed;
        let lvl = 'Lv1'; if (s > this.baseBaseSpeed * 1.5) lvl = 'Lv2'; if (s > this.baseBaseSpeed * 2.0) lvl = 'Lv3';
        this._speedLevelEl.textContent = lvl; this._speedLevelEl.style.display = 'block';
        // 隐藏 0.6s 后
        setTimeout(()=>{ this._speedLevelEl.style.display = 'none'; }, 600);
      }
    }
    ud._lastFrame = ud.cycleFrame;
  }

  // ---------- 玩家物理、跳跃与简单动画 ----------
  _updatePlayer(dt) {
    const p = this.player;
    const ud = p.userData;

    // 横向移动（A/D）——保持最小速度阈值影响位置更新
    const lateralSpeed = 5;
    p.position.x += this.input.right * lateralSpeed * dt;
    p.position.x = THREE.MathUtils.clamp(p.position.x, -2.6, 2.6);

    // 跳跃（按空格）——支持跑步时提高跳跃
    if (this.input.jump && ud.onGround && !ud.fallen && !ud._jumpHandled) {
      // 如果在跑步时从腾空帧触发，给予更大初速度
      if (ud._jumpFromRun) ud.velocityY = ud.jumpVelocity + 0.2;
      else ud.velocityY = ud.jumpVelocity;
      ud.onGround = false;
      ud.jumpTimer = 0;
      ud._jumpHandled = true;
    }
    if (!this.input.jump) ud._jumpHandled = false;

    // 重力
    ud.velocityY += this.gravity * dt;
    p.position.y += ud.velocityY * dt;

    // 落地检测与缓冲：使用 jumpBuffer 处理落地缓冲
    const groundY = 0.25;
    const wasOnGround = !!ud._wasOnGround;
    if (p.position.y <= groundY) {
      p.position.y = groundY;
      ud.velocityY = 0;
      if (!ud.onGround) {
        ud.onGround = true;
      }
    }
    // 落地瞬间检测：如果从空中变为着地，生成微小灰尘粒子并播放落地缓冲
    if (!wasOnGround && ud.onGround) {
      // 生成灰尘粒子（轻量）
      const dust = new THREE.Mesh(new THREE.SphereGeometry(0.04, 6, 6), new THREE.MeshBasicMaterial({ color: 0x666666, transparent: true }));
      dust.position.set(p.position.x, p.position.y - 0.12, p.position.z + 0.06);
      this.scene.add(dust);
      this._particles.push({ mesh: dust, life: 1.0, maxLife: 1.0 });
      // 如果高速阶段添加拖影
      if (this.score > 800) {
        const trail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.02, 0.18), new THREE.MeshStandardMaterial({ color: 0x2b6cff, transparent: true, opacity: 0.45 }));
        trail.position.set(p.position.x, p.position.y - 0.3, p.position.z + 0.08);
        this.scene.add(trail);
        this._particles.push({ mesh: trail, life: 0.25, maxLife: 0.25 });
      }
    }
    ud._wasOnGround = ud.onGround;

    // 简单跑步帧动画替换：通过 runCycle 控制头部微抬
    // 仅在实际前进（forwardSpeed>0）时增加 runCycle，避免 ready 状态或静止时抖动
    if (ud.forwardSpeed > 0) ud.runCycle += ud.forwardSpeed * dt * 0.3;
    const headBob = Math.sin(ud.runCycle * 6) * 0.04; // 头部微抬振幅
    if (ud.head && ud.head.position) ud.head.position.y = 2.15 + Math.abs(headBob);

    // 视觉抖动只应用于角色局部（不影响相机）——微微上下移动整体 torso（视觉）
    if (ud.torso) ud.torso.position.y = THREE.MathUtils.lerp(ud.torso.position.y || 1.2, 1.2 + (ud.forwardSpeed > 0 ? Math.sin(ud.runCycle * 6) * 0.02 : 0), 0.2);

    // -----------------------
    // 四肢与躯干摆动（仅修改模型旋转，不影响碰撞体）
    // 要求：按 W/A/D 任一方向移动时触发摆动；停止时平滑归零
    // 摆动参数（可调整）：
    const legAmp = 20 * Math.PI / 180; // 左右腿摆角 ±20°
    const armAmp = 15 * Math.PI / 180; // 手臂摆角 ±15°
    const bodyYawAmp = 3 * Math.PI / 180; // 躯干左右扭转 ±3°
    const speedFactor = Math.min(1, ud.forwardSpeed / Math.max(1, this.baseSpeed));
    const phase = ud.runCycle * 6; // 用 runCycle 驱动摆动
    const moveActive = (this.input.forward > 0) || (this.input.right !== 0);

    // 目标角度
    const legTarget = moveActive ? Math.sin(phase) * legAmp * (1 + 0.5 * speedFactor) : 0;
    const armTarget = moveActive ? -Math.sin(phase) * armAmp * (1 + 0.5 * speedFactor) : 0; // 反向
    const bodyTarget = moveActive ? Math.sin(phase * 0.5) * bodyYawAmp * (0.5 + 0.5 * speedFactor) : 0;

    // 平滑插值到目标（不会影响碰撞体）
    const interp = 0.18; // 平滑系数
    if (ud.legL) ud.legL.rotation.x = THREE.MathUtils.lerp(ud.legL.rotation.x || 0, legTarget, interp);
    if (ud.legR) ud.legR.rotation.x = THREE.MathUtils.lerp(ud.legR.rotation.x || 0, -legTarget, interp);
    if (ud.armL) ud.armL.rotation.x = THREE.MathUtils.lerp(ud.armL.rotation.x || 0, armTarget, interp);
    if (ud.armR) ud.armR.rotation.x = THREE.MathUtils.lerp(ud.armR.rotation.x || 0, -armTarget, interp);
    if (ud.torso) ud.torso.rotation.y = THREE.MathUtils.lerp(ud.torso.rotation.y || 0, bodyTarget, interp);
    // -----------------------

    // 如果摔倒（碰撞时设置），播放摔倒姿态
    if (ud.fallen) {
      // 倾倒并减速（使用 torso 而非未定义的 body）
      if (ud.torso) ud.torso.rotation.z = THREE.MathUtils.lerp(ud.torso.rotation.z, Math.PI * 0.9, 0.12);
    } else {
      if (ud.torso) ud.torso.rotation.z = THREE.MathUtils.lerp(ud.torso.rotation.z, 0, 0.12);
    }
  }

  // 脚底盒与赛道的碰撞解决，确保脚底不穿透赛道或障碍底面
  _resolveFootGroundCollision() {
    const p = this.player; const ud = p.userData;
    const footBoxHalf = this.playerCollider.footBox;
    const footCenter = new THREE.Vector3(p.position.x, p.position.y - 0.07 + this.playerCollider.footOffsetY, p.position.z);
    const footBox = new THREE.Box3(
      new THREE.Vector3(footCenter.x - footBoxHalf.halfX, footCenter.y - footBoxHalf.halfY, footCenter.z - footBoxHalf.halfZ),
      new THREE.Vector3(footCenter.x + footBoxHalf.halfX, footCenter.y + footBoxHalf.halfY, footCenter.z + footBoxHalf.halfZ)
    );

    // 检查赛道段并将玩家抬起到赛道表面上方（加入 0.1 单位缓冲）
    for (let s of this.trackSegments) {
      if (!s.mesh) continue;
      const segBox = new THREE.Box3().setFromObject(s.mesh);
      if (footBox.intersectsBox(segBox)) {
        const topY = segBox.max.y;
        p.position.y = topY + 0.1; // 落地缓冲 0.1
        ud.velocityY = 0; ud.onGround = true;
        return;
      }
    }

    // 如果没有与赛道交互，则使用默认地面高度
    const groundY = 0.25;
    if (p.position.y <= groundY) {
      p.position.y = groundY + 0.1;
      ud.velocityY = 0; ud.onGround = true;
    } else {
      ud.onGround = false;
    }
  }

  // ---------- 清理已通过物件 ----------
  _cleanupPassedObjects() {
    // 清理赛道段：当段在玩家后方一定距离时移除
    while (this.trackSegments.length && (this.trackSegments[0].mesh.position.z - this.player.position.z) > 30) {
      const s = this.trackSegments.shift();
      this.scene.remove(s.mesh);
      if (s.mesh.geometry) s.mesh.geometry.dispose();
      if (s.mesh.material && s.mesh.material.map) s.mesh.material.map.dispose();
      if (s.mesh.material) s.mesh.material.dispose();
    }

    // 清理障碍：基于玩家位置，障碍在玩家后方 30 单位时移除
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      if ((o.mesh.position.z - this.player.position.z) > 30) {
        this.scene.remove(o.mesh);
        if (o.mesh.geometry) o.mesh.geometry.dispose();
        if (o.mesh.material && o.mesh.material.map) o.mesh.material.map.dispose();
        if (o.mesh.material) o.mesh.material.dispose();
        this.obstacles.splice(i, 1);
      }
    }
    // 清理赛道边护栏/装饰等（若有存储）——保留以拓展
  }

  // ---------- 碰撞检测与响应 ----------
  _checkCollisions() {
    // 只在 playing 状态检测碰撞
    if (this.gameState !== 'playing') return;
    if (this.player.userData.fallen) return;
    const p = this.player;
    // 使用脚底薄盒子优先检测（防止脚穿模），身体使用双球近似胶囊
    const footBoxHalf = this.playerCollider.footBox;
    const footCenter = new THREE.Vector3(p.position.x, p.position.y - 0.07 + this.playerCollider.footOffsetY, p.position.z);
    const footBox = new THREE.Box3(
      new THREE.Vector3(footCenter.x - footBoxHalf.halfX, footCenter.y - footBoxHalf.halfY, footCenter.z - footBoxHalf.halfZ),
      new THREE.Vector3(footCenter.x + footBoxHalf.halfX, footCenter.y + footBoxHalf.halfY, footCenter.z + footBoxHalf.halfZ)
    );
    const bodyLower = new THREE.Vector3(p.position.x, p.position.y - 0.07 + this.playerCollider.bodyOffsetY - this.playerCollider.bodyCapsuleHalfHeight, p.position.z);
    const bodyUpper = new THREE.Vector3(p.position.x, p.position.y - 0.07 + this.playerCollider.bodyOffsetY + this.playerCollider.bodyCapsuleHalfHeight, p.position.z);
    const bodyR = this.playerCollider.bodyRadius;

    // helper: 检查球与 AABB 的碰撞
    const sphereIntersectsBox = (center, radius, box) => {
      // 找到 box 中最接近 center 的点
      const x = Math.max(box.min.x, Math.min(center.x, box.max.x));
      const y = Math.max(box.min.y, Math.min(center.y, box.max.y));
      const z = Math.max(box.min.z, Math.min(center.z, box.max.z));
      const dx = x - center.x, dy = y - center.y, dz = z - center.z;
      return (dx*dx + dy*dy + dz*dz) <= (radius * radius + 1e-6);
    };

    for (let o of this.obstacles) {
      if (!o.mesh) continue;
      const box = new THREE.Box3().setFromObject(o.mesh);

      // 如果已经通过（在玩家后方），跳过碰撞并标记为 passed
      if (!o.passed && (o.mesh.position.z - p.position.z) > 0) {
        o.passed = true;
        this.perfectDodgeCount++;
        if (this.perfectDodgeCount >= 10) {
          this.perfectDodgeCount = 0;
          if (this.onPerfect) this.onPerfect();
          this.score += 100;
        }
      }

      // 若处于无敌状态则忽略碰撞
      if (this.invincible) continue;

      // 脚底薄盒子优先：若脚底盒与障碍相交且玩家脚部低于障碍顶部，则视为碰撞
      if (footBox.intersectsBox(box)) {
        const obstacleTop = box.max.y;
        const playerFootY = footCenter.y - footBoxHalf.halfY;
        // 如果脚位于障碍顶部之下或与其重叠，判定为碰撞
        if (playerFootY <= obstacleTop + 0.05) {
          this._handleCollision();
          return;
        }
      }

      // 身体胶囊近似检测（用上下两球检测）
      const lowerHit = sphereIntersectsBox(bodyLower, bodyR, box);
      const upperHit = sphereIntersectsBox(bodyUpper, bodyR, box);
      if (lowerHit || upperHit) {
        this._handleCollision();
        return;
      }
    }
  }

  _handleCollision() {
    // 播放摔倒动画并切换到 gameOver 状态
    this.player.userData.fallen = true;
    // 逐渐减速
    this.player.userData.forwardSpeed = Math.max(0, this.player.userData.forwardSpeed * 0.2);
    this.gameState = 'gameOver';
    if (this.onPause) this.onPause(this.score);
  }

  // 重置游戏
  restart() {
    // 清理场景并重置参数
    // 切回准备状态并重置数据
    this.gameState = 'ready';
    this.score = 0; this.totalDistance = 0;
    // 重置玩家位置/状态，角色居中在赛道
    this.player.position.set(0, 0.3, 0);
    this.player.userData.velocityY = 0; this.player.userData.onGround = true; this.player.userData.fallen = false;
    this.player.userData.forwardSpeed = 0; this.player.userData.runCycle = 0;
    if (this.player.userData.torso) this.player.userData.torso.rotation.z = 0;
    // 退出任何无敌/道具状态
    this.invincible = false; this.invincibleTimer = 0;
    // 重置赛道，开局若干段无障碍
    this._initTrack();
    if (this.onResume) this.onResume();
  }

  onWindowResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }
}
