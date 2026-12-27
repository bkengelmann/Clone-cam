# Doppel

Clone camera on your phone. Prop the phone up, grab the empty room, then step into the shot a few times in different spots. Every take of you ends up in one photo or video.

Open it in Safari and use Share > Add to Home Screen so it runs full screen.

## How it works
1. **Empty room**: step out of the shot and tap the blue ROOM button. Each take is compared with this picture, and only what's different (you) is cut out.
2. **Takes** (up to 6): the earlier takes show see-through over the live camera so you can pick a fresh spot. The timer (3, 5 or 10 s) beeps so you can hear it across the room. A Bluetooth clicker works too (Enter, Space, Page Down or right arrow).
3. **Fine-tune**: pick a take in the strip. Pink shows what's cut from it. Sensitivity, Grow and Soft edge change the auto cut; the brush fixes spots (Keep paints the take in, Remove hides it, Auto hands it back). Undo goes back step by step.
4. **Save** the photo (full camera size JPEG) or the video (MP4 on iPhone) to Photos.

## Video mode
- Each take records up to 30 s with sound. While you record, the earlier takes play from the start so you can react to yourself (tick "Hear earlier takes" with earbuds to hear them too).
- **Start later** slides a take's timing, **Sound from this take** mutes or keeps its audio in the saved video.

## Help it gets
- **Phone moved**: if the live view no longer lines up with the empty room, a yellow warning shows and the room is overlaid faintly so you can line it back up. Small bumps are lined up automatically for each take.
- **Light changed**: Match light evens out each take's brightness and colour against the empty room.
- **Turned the phone**: the shot keeps the way you held the phone for the empty room and asks you to turn back if you rotate.
- **No empty room?** Tap Skip. Take 1 becomes the background and you paint the other takes in with Keep.
- The shot in progress is saved on the phone, so Continue picks it up after closing the app. Nothing is uploaded.

## Files
- `index.html`, `style.css`, `app.js`: the app (no build step, no libraries). Cutting runs on a 256 px grid: difference against the room, clean-up, hole fill, grow, soften; WebGL layers the takes at full size.
- `sw.js`, `manifest.webmanifest`: offline use and Home Screen install
- `icons/`: Blender logo (`tools/logo_scene.py`, cut by `tools/icons.py`) and the misprinted wordmark (`tools/wordmark.py`)
- `tests/e2e.js`: full play-through in Chromium at iPhone size with a drawn fake camera (64 checks)
