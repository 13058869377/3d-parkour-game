# 跑酷小游戏（基于 Three.js）

说明：这是一个纯前端的 3D 跑酷示例，使用 Three.js 实现。可以在 VSCode 中使用 Live Server 直接打开 `index.html` 运行。

运行步骤（VSCode）：

1. 安装扩展：在 VSCode 中安装 `Live Server`。
2. 打开工作区到本项目根目录（包含 `index.html`）。
3. 右键 `index.html` → 选择 `Open with Live Server`。

按键说明：
- WASD：前后左右移动
- 空格：跳跃
- Shift：冲刺（短时间加速并计分加倍）
- 鼠标拖动：微调相机视角

代码说明：
- `src/main.js`：应用入口，初始化渲染器、相机、灯光、游戏循环以及UI交互。
- `src/game.js`：核心游戏逻辑，包括玩家、赛道管理、碰撞、计分和难度调整。

替换资源说明：
- 更换赛道纹理：将你的贴图文件放到 `assets/`，并在 `src/game.js` 中替换 `groundTexture` 的路径。
- 调整跳跃高度：修改 `Player` 类中 `jumpVelocity` 的值（注释中有位置）。

如需打包或进一步优化（例如使用更高质量模型、增加后期 DOF），可使用构建工具将依赖纳入项目并替换占位纹理。
