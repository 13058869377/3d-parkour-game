import * as THREE from 'https://unpkg.com/three@0.152.2/build/three.module.js';
import { Game } from './game.js';

// 初始化游戏并处理输入、UI
const container = document.body;
const game = new Game({ canvasContainer: container });

// 初始相机位置
game.camera.position.set(0, 4, 8);

// UI 元素
const scoreEl = document.getElementById('score');
const startPrompt = document.getElementById('startPrompt');
const gameOverUI = document.getElementById('gameOverUI'); // 游戏结束面板容器
const finalScore = document.getElementById('finalScore');
const restartBtn = document.getElementById('restartBtn');

// 游戏暂停回调
// 游戏暂停回调（碰撞后：gameOver）
game.onPause = (score) => {
  // 仅在 gameOver 状态显示结束面板
  if (game.gameState === 'gameOver') {
    if (gameOverUI) gameOverUI.style.display = 'flex'; // 显示结束 UI
    if (finalScore) finalScore.textContent = `得分: ${score}`;
  }
};
// 恢复回调（用于 restart 时隐藏结束面板）
game.onResume = () => {
  if (gameOverUI) gameOverUI.style.display = 'none';
};

// 确保开始提示显示，结束面板隐藏（初始化）
if (startPrompt) startPrompt.style.display = 'block';
if (gameOverUI) gameOverUI.style.display = 'none';

restartBtn.addEventListener('click', () => {
  // 点击重新开始：隐藏结束面板并重置游戏到 ready
  if (gameOverUI) gameOverUI.style.display = 'none';
  game.restart();
  if (startPrompt) startPrompt.style.display = 'block';
});

// --- 输入处理（键盘） ---
const keyMap = {};
window.addEventListener('keydown', (e) => { keyMap[e.code] = true; updateInputFromKeys(); });
window.addEventListener('keyup', (e) => { keyMap[e.code] = false; updateInputFromKeys(); });

function updateInputFromKeys() {
  // W 为前进（1），S 暂时忽略（不往后跑），A/D 为左右
  // 只有在 playing 状态下才接受控制输入（避免 ready 时触发跳跃/移动）
  if (game.gameState === 'playing') {
    game.input.forward = keyMap['KeyW'] ? 1 : 0;
    game.input.right = (keyMap['KeyD'] ? 1 : 0) - (keyMap['KeyA'] ? 1 : 0);
    game.input.jump = !!keyMap['Space'];
    game.input.sprint = !!keyMap['ShiftLeft'] || !!keyMap['ShiftRight'];
  } else {
    // 非 playing 状态输入清除
    game.input.forward = 0; game.input.right = 0; game.input.jump = false; game.input.sprint = false;
  }
}

// 鼠标拖动用于微调相机偏移
let isPointerDown = false; let lastX = 0;
window.addEventListener('pointerdown', (e) => { isPointerDown = true; lastX = e.clientX; });
window.addEventListener('pointerup', () => { isPointerDown = false; });
window.addEventListener('pointermove', (e) => {
  if (!isPointerDown) return;
  const dx = (e.clientX - lastX) * 0.004; lastX = e.clientX;
  // 通过旋转 camOffset 来实现绕玩家的左右微调（仅水平微调，垂直完全锁死）
  const off = game.camOffset;
  const angle = dx;
  const r = Math.sqrt(off.x * off.x + off.z * off.z + off.y * off.y);
  // 当前 yaw（绕 Y 轴），仅允许微调 ±10°（约 0.1745 rad）
  const yaw = Math.atan2(off.x, off.z) + angle;
  const yawClamped = Math.max(-0.1745, Math.min(0.1745, yaw)); // ±10°
  // 固定 pitch（垂直角度锁死），保持原有高度比
  const fixedPitch = Math.atan2(4, 10); // 与初始 camOffset(0,4,10) 保持相似仰角
  const cosP = Math.cos(fixedPitch);
  game.camOffset.x = r * Math.sin(yawClamped) * cosP;
  game.camOffset.z = r * Math.cos(yawClamped) * cosP;
  game.camOffset.y = r * Math.sin(fixedPitch);
});

// 开始键处理：在 ready 状态按 Space 开始游戏
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && game.gameState === 'ready') {
    e.preventDefault();
    game.start();
    // 隐藏提示
    const sp = document.getElementById('startPrompt'); if (sp) sp.style.display = 'none';
    return;
  }
});

// 主循环
function animate() {
  requestAnimationFrame(animate);
  game.update();
  // HUD 更新
  scoreEl.textContent = `分数: ${game.score}`;
}
animate();
