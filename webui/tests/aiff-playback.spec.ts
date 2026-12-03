import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

test('plays, pauses and seeks original AIFF PCM through Web Audio', async ({ page }) => {
  const frames = 44100 * 2;
  const data = Buffer.alloc(54 + frames * 2);
  data.write('FORM', 0); data.writeUInt32BE(data.length - 8, 4); data.write('AIFF', 8);
  data.write('COMM', 12); data.writeUInt32BE(18, 16); data.writeUInt16BE(1, 20);
  data.writeUInt32BE(frames, 22); data.writeUInt16BE(16, 26);
  data.writeUInt16BE(16398, 28); data.writeUInt32BE(0xac440000, 30);
  data.write('SSND', 38); data.writeUInt32BE(8 + frames * 2, 42);
  for (let i = 0; i < frames; i++) data.writeInt16BE(Math.round(Math.sin(i / 10) * 10000), 54 + i * 2);
  await page.route('**/fixture.aiff', route => route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, body: data }));
  await page.setContent('<button id="start">Start</button>');
  await page.addScriptTag({ path: resolve('static/aiff-pcm.js') });
  await page.evaluate(() => {
    document.getElementById('start')!.addEventListener('click', () => {
      const context = new AudioContext();
      // @ts-expect-error The reader is a classic script exposed on window.
      window.testPlayer = new window.SoulSyncAiff.Player(context);
      // @ts-expect-error Test-only state.
      window.testPlayer.volume = 0;
      // @ts-expect-error Test-only state.
      window.testPlayer.src = 'http://127.0.0.1:8008/fixture.aiff';
    });
  });
  await page.click('#start');
  const result = await page.evaluate(async () => {
    // @ts-expect-error Test-only state.
    const player = window.testPlayer;
    await player.load();
    if (player.error) throw new Error(player.error.message);
    await player.play();
    await new Promise(resolve => setTimeout(resolve, 200));
    const advanced = player.currentTime;
    player.pause();
    const paused = player.currentTime;
    player.currentTime = 1;
    await player.play();
    await new Promise(resolve => setTimeout(resolve, 150));
    const sought = player.currentTime;
    const duration = player.duration;
    player.dispose();
    await player.context.close();
    return { advanced, paused, sought, duration };
  });
  expect(result.duration).toBe(2);
  expect(result.advanced).toBeGreaterThan(0.1);
  expect(result.paused).toBeGreaterThanOrEqual(result.advanced);
  expect(result.sought).toBeGreaterThan(1.05);
});
