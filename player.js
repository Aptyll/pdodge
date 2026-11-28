// ---------------------------------------------------------------------------
// How the player looks. Placeholder until the character design is picked:
// everything about the player's appearance lives in drawPlayer, so a new
// design only has to replace this file.
//
// drawPlayer(ctx, look) draws in world space. `look` has:
//   x, y          position
//   angle         facing, in radians (0 = right)
//   speed01       0..1, how fast the player moves relative to a dash
//   dashing       true during a dash
//   ready01       0..1, how recharged the dash is
//   time          seconds, for idle animation
//   accent        the current region's accent color
// ---------------------------------------------------------------------------

const PLAYER_BODY = '#d6e2f7';
const PLAYER_TRIM = '#2fe0c0';

function drawPlayer(ctx, look) {
  const { x, y, angle, speed01, dashing, ready01, time } = look;
  const stretch = 1 + speed01 * 0.45;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(stretch, 1 / stretch);

  // soft glow, brighter when the dash is ready
  ctx.shadowColor = PLAYER_TRIM;
  ctx.shadowBlur = dashing ? 26 : 10 * ready01;

  // two trailing trim shards; they light up as the dash recharges
  ctx.fillStyle = PLAYER_TRIM;
  ctx.globalAlpha = 0.35 + 0.65 * ready01;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(-3, side * 4);
    ctx.lineTo(-15, side * 11);
    ctx.lineTo(-9, side * 3);
    ctx.closePath();
    ctx.fill();
  }

  // main body: a kite pointing where the player faces
  ctx.globalAlpha = 1;
  ctx.fillStyle = PLAYER_BODY;
  ctx.beginPath();
  ctx.moveTo(13, 0);
  ctx.lineTo(-5, -8);
  ctx.lineTo(-1, 0);
  ctx.lineTo(-5, 8);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;

  // a small diamond that bobs just ahead, like a sight
  const bob = Math.sin(time * 4) * 1.5;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(22 + bob, 0); ctx.lineTo(19 + bob, -3); ctx.lineTo(16 + bob, 0); ctx.lineTo(19 + bob, 3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
