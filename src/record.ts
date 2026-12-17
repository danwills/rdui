// Recording the sim as a video file. The recorder steps the sim itself, frame by frame (the main
// loop pauses meanwhile), so the video has exactly the asked-for frame rate and length however slow
// the device is: each frame is the sim after `stepsPerFrame` more steps, rendered as the view shows
// it, encoded with WebCodecs (H.264, else VP9) and muxed into an MP4. Optionally every reagent is saved too, each
// frame, as its own sequence of float EXR images (the raw values, no palette).
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { encodeEXR, ZipWriter } from './exr';
import { keepRecording, openRecordings } from './recordings';
import type { Simulation, ViewOptions } from './sim';
import { el, section, button } from './ui';
import { ladder } from './ladder';

export interface RecordOptions {
  seconds: number;
  fps: number;
  /** Sim steps between video frames. */
  stepsPerFrame: number;
  /** Video size as a multiple of the sim's grid (rounded to even pixels). */
  scale: number;
  /** Bits per pixel per frame (about 0.1 is light, 0.6 near lossless for these fields). */
  bpp: number;
  /** Also save each reagent as a sequence of EXRs: 32-bit float or half; or PNG greys (each reagent over its first frame's range). */
  exr?: 'float' | 'half' | 'png';
  /** false: no video, just the frames handed to `beauty` (an image sequence) */
  video?: boolean;
  /** steps in whole cycles of this many (a rule that takes turns at passes) */
  cycle?: number;
}

const CODECS: [string, 'avc' | 'vp9'][] = [['avc1.640034', 'avc'], ['avc1.4d0034', 'avc'], ['avc1.42003e', 'avc'], ['vp09.00.51.08', 'vp9']];

/**
 * Records `o.seconds` of video from `sim`; `progress(done, total)` after each frame; stops early (with what it has) when
 * `cancelled()`. `state(values, frame)`, if given, gets the whole field after each frame (S·4 floats per cell, rows from the top).
 */
export async function recordVideo(device: GPUDevice, sim: Simulation, view: () => ViewOptions, o: RecordOptions,
  progress: (done: number, total: number) => void, cancelled: () => boolean, each?: (frame: number, total: number) => void | Promise<void>,
  state?: (values: Float32Array, frame: number) => Promise<void>,
  beauty?: (img: ImageData, frame: number) => Promise<void>): Promise<Blob> {
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  const width = even(sim.width * o.scale), height = even(sim.height * o.scale);
  const total = Math.max(1, Math.round(o.seconds * o.fps));
  const bitrate = Math.round(Math.min(80e6, Math.max(5e5, o.bpp * width * height * o.fps)));
  let chosen: [string, 'avc' | 'vp9'] | null = null;
  const video = o.video !== false;
  for (const c of video ? CODECS : []) {
    const sup = await VideoEncoder.isConfigSupported({ codec: c[0], width, height, bitrate, framerate: o.fps }).catch(() => null);
    if (sup?.supported) { chosen = c; break; }
  }
  if (video && !chosen) throw new Error(`this browser can't encode ${width}×${height} video (no H.264 or VP9 encoder for that size)`);
  const muxer = chosen ? new Muxer({ target: new ArrayBufferTarget(), video: { codec: chosen[1], width, height, frameRate: o.fps }, fastStart: 'in-memory' }) : null;
  let failure: unknown = null;
  const encoder = chosen ? new VideoEncoder({ output: (chunk, meta) => muxer!.addVideoChunk(chunk, meta), error: (e) => (failure = e) }) : null;
  encoder?.configure({ codec: chosen![0], width, height, bitrate, framerate: o.fps, latencyMode: 'quality' });

  // each frame is rendered into a texture and read back (a WebGPU OffscreenCanvas's transferToImageBitmap
  // gave black frames), in the format the render pipeline draws in (the canvas's preferred one)
  const format = navigator.gpu.getPreferredCanvasFormat();
  const target = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const stride = Math.ceil((width * 4) / 256) * 256;
  const readback = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const fieldBack = state ? device.createBuffer({ size: sim.stateBuffer.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) : null;
  const us = 1e6 / o.fps;
  // a frame's steps sent in chunks the GPU finishes in well under a second, each waited for: in one batch, Mud cracks
  // at 1024² ran long enough that Chrome took the GPU for hung and lost the device (Dan). The chunk grows while
  // they're quick, halves when slow.
  const cycle = Math.max(1, o.cycle ?? 1);
  let per = 4;
  const stepAll = async (n: number) => {
    for (let left = n; left > 0;) {
      const k = Math.min(left, per * cycle);
      const e = device.createCommandEncoder();
      sim.step(e, k);
      const t = performance.now();
      device.queue.submit([e.finish()]);
      await device.queue.onSubmittedWorkDone();
      const ms = performance.now() - t;
      left -= k;
      if (ms < 50 && k === per * cycle) per *= 2;
      else if (ms > 150) per = Math.max(1, Math.floor(per / 2));
    }
  };
  try {
    for (let i = 0; i < total && !cancelled(); i++) {
      if (failure) throw failure;
      if (i > 0) { await each?.(i, total); await stepAll(o.stepsPerFrame); }
      const enc = device.createCommandEncoder();
      sim.render(enc, target.createView(), width, height, view());
      enc.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: stride }, [width, height]);
      if (fieldBack) enc.copyBufferToBuffer(sim.stateBuffer, 0, fieldBack, 0, fieldBack.size);
      device.queue.submit([enc.finish()]);
      let field: Promise<void> | undefined;
      if (fieldBack && state) {
        await fieldBack.mapAsync(GPUMapMode.READ);
        const values = new Float32Array(fieldBack.getMappedRange().slice(0));
        fieldBack.unmap();
        field = state(values, i);
      }
      await readback.mapAsync(GPUMapMode.READ);
      const px = new Uint8Array(readback.getMappedRange());
      const still = beauty ? beauty(toImage(px, width, height, stride, format), i) : undefined;
      if (encoder) {
        const frame = new VideoFrame(px, {
          format: format === 'bgra8unorm' ? 'BGRX' : 'RGBX', codedWidth: width, codedHeight: height,
          layout: [{ offset: 0, stride }], timestamp: Math.round(i * us), duration: Math.round(us),
        });
        encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(o.fps * 2)) === 0 });
        frame.close();
      }
      readback.unmap();
      await field;
      await still;
      while (encoder && encoder.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 4));
      progress(i + 1, total);
    }
    await encoder?.flush();
    if (failure) throw failure;
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
    target.destroy();
    readback.destroy();
    fieldBack?.destroy();
  }
  if (!muxer) return new Blob([]);
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

/** Read-back pixels (rows `stride` bytes apart, in the canvas's format) as ImageData, opaque. */
function toImage(src: Uint8Array, width: number, height: number, stride: number, format: GPUTextureFormat) {
  const img = new ImageData(width, height), bgra = format === 'bgra8unorm';
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const s = y * stride + x * 4, d = (y * width + x) * 4;
    img.data[d] = src[s + (bgra ? 2 : 0)]; img.data[d + 1] = src[s + 1]; img.data[d + 2] = src[s + (bgra ? 0 : 2)]; img.data[d + 3] = 255;
  }
  return img;
}

async function pngOf(img: ImageData) {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/** A reagent's values as a grey PNG, lo black to hi white. */
function greyPng(v: Float32Array, width: number, height: number, lo: number, hi: number) {
  const img = new ImageData(width, height), k = hi > lo ? 255 / (hi - lo) : 0;
  for (let c = 0; c < v.length; c++) {
    const g = Math.max(0, Math.min(255, Math.round((v[c] - lo) * k)));
    img.data[c * 4] = img.data[c * 4 + 1] = img.data[c * 4 + 2] = g; img.data[c * 4 + 3] = 255;
  }
  return pngOf(img);
}

export interface RecordEnv {
  device: GPUDevice;
  sim(): Simulation;
  view(): ViewOptions;
  /** The sim's current steps per frame (the default between video frames). */
  stepsPerFrame(): number;
  /** Pauses the main loop (true) or puts it back as it was (false). */
  hold(on: boolean): void;
  name(): string;
  /** The rule's step cycle (passes taken in turn): steps go in whole cycles. */
  cycle?(): number;
  /** The rule's reagent names, in layout order. */
  reagents(): string[];
  /** Called before each frame after the first is stepped (lab scripts paint while recording). */
  eachFrame?(frame: number, total: number): void | Promise<void>;
}

/** The Record section of the panel. */
export function recordSection(env: RecordEnv) {
  const num = (value: string, min: number, title: string) => {
    const i = el('input', { type: 'number', class: 'num', min: String(min), step: 'any', value, title });
    i.addEventListener('keydown', (e) => e.stopPropagation());
    return i;
  };
  const secs = num('30', 0.1, 'length of the video, in seconds');
  const fps = num('30', 1, 'video frames per second');
  const steps = num('', 1, 'sim steps between video frames (empty: the sim\'s steps/frame)');
  const scale = el('select', {}, ...[[0.5, '½'], [1, '1×'], [2, '2×'], [4, '4×']].map(([v, t]) => el('option', { value: String(v) }, String(t))));
  scale.value = '1';
  const quality = el('select', {}, ...[[0.1, 'light'], [0.25, 'good'], [0.6, 'high']].map(([v, t]) => el('option', { value: String(v) }, String(t))));
  quality.value = '0.6';
  // (every reagent too, each its own image (or sequence): EXR's raw values, or PNG greys (Dan))
  const exr = el('select', { title: 'also save every reagent, each frame, as its own image (sequence), with the video, the image or the image sequence: the raw values as OpenEXR (one channel Y, no palette), or grey PNGs (each reagent black to white over its range in the first frame); into a folder you pick, or as a zip where the browser can\'t write folders' },
    ...[['', 'no'], ['png', 'PNG greys'], ['float', 'EXR float 32'], ['half', 'EXR half 16']].map(([v, t]) => el('option', { value: v }, t)));
  exr.value = '';
  const exrRow = el('label', { class: 'row', title: exr.title }, el('span', {}, 'Reagents'), exr);
  const row = (label: string, input: HTMLElement, hint = '') => el('label', { class: 'row' }, el('span', {}, label), input, el('output', {}, hint));
  const stepsOut = el('output');
  const stepsRow = el('label', { class: 'row' }, el('span', {}, 'Steps/Frame'), steps, stepsOut);
  // (ticked: the sim's own steps a frame, as AFAP set them, the box greyed showing it; unticked: the box's (Dan))
  const asSim = el('input', { type: 'checkbox', checked: '' });
  const asSimRow = el('label', { class: 'check', title: 'record with the steps a frame the sim is taking now (as AFAP set them; for "as many as possible", what that has come to lately); untick to set your own' }, asSim, 'Steps As The Sim');
  asSim.addEventListener('change', () => { if (!asSim.checked && !steps.value) steps.value = String(env.stepsPerFrame()); update(); });
  for (const [box, lo] of [[secs, 0.1], [fps, 1], [steps, 1]] as [HTMLInputElement, number][]) {
    ladder(box, {
      get: () => Number(box.value) || (box === steps ? env.stepsPerFrame() : lo),
      set: (v) => { box.value = String(box === secs ? +v.toPrecision(6) : Math.round(v)); update(); },
      range: box === secs ? [0, 60] : box === fps ? [1, 120] : [1, 500], clamp: [lo, 1e6],
    });
    box.addEventListener('input', () => update());
  }
  const info = el('p', { class: 'hint' });
  const status = el('p', { class: 'hint' });
  const bar = el('progress', { max: '1', value: '0', class: 'rec-progress' });
  bar.style.display = 'none';
  let running = false, stop = false;
  const go = button('● Record', () => (running ? (stop = true) : void record()), 'step the sim and record it: the main sim pauses meanwhile, and the video downloads when done');
  const opts = (): RecordOptions => ({
    seconds: Math.max(0.1, Number(secs.value) || 30),
    fps: Math.max(1, Math.round(Number(fps.value) || 30)),
    stepsPerFrame: Math.max(1, Math.round((asSim.checked ? 0 : Number(steps.value)) || env.stepsPerFrame())),
    scale: Number(scale.value),
    bpp: Number(quality.value),
    exr: (exr.value || undefined) as RecordOptions['exr'],
    cycle: env.cycle?.() ?? 1,
  });
  function update() {
    const o = opts(), sim = env.sim(), frames = Math.round(o.seconds * o.fps);
    steps.disabled = asSim.checked;
    if (asSim.checked) steps.value = String(env.stepsPerFrame());
    steps.placeholder = String(env.stepsPerFrame());
    stepsOut.textContent = asSim.checked ? 'as sim' : '';
    const w = Math.round((sim.width * o.scale) / 2) * 2, h = Math.round((sim.height * o.scale) / 2) * 2;
    info.textContent = `${frames} frames of ${w}×${h}: ${(frames * o.stepsPerFrame).toLocaleString()} sim steps, about ${((o.bpp * w * h * o.fps * o.seconds) / 8e6).toFixed(1)} MB`;
    if (o.exr) {
      const n = env.reagents().length;
      info.textContent += `; and ${n} ${o.exr === 'png' ? 'PNG' : 'EXR'} sequences of ${sim.width}×${sim.height}${o.exr === 'png' ? '' : `, at most ${((frames * n * sim.width * sim.height * (o.exr === 'half' ? 2 : 4)) / 1e6).toFixed(0)} MB before compression`}`;
    }
  }
  for (const s of [scale, quality, exr]) s.addEventListener('change', update);

  type Picker = { showDirectoryPicker?(o: { id?: string; mode?: string }): Promise<FileSystemDirectoryHandle> };
  /** Where the EXRs go: a new folder inside one the person picks, else a zip (downloaded at the end). */
  async function exrSink(stem: string) {
    const pick = (window as unknown as Picker).showDirectoryPicker;
    if (pick) {
      const parent = await pick.call(window, { id: 'rdui-exr', mode: 'readwrite' });
      const top = await parent.getDirectoryHandle(stem, { create: true });
      const dirs = new Map<string, FileSystemDirectoryHandle>();
      return {
        where: `${parent.name}/${stem}`,
        async write(dir: string, file: string, data: Uint8Array) {
          let d = dirs.get(dir);
          if (!d) dirs.set(dir, (d = await top.getDirectoryHandle(dir, { create: true })));
          const w = await (await d.getFileHandle(file, { create: true })).createWritable();
          await w.write(data as Uint8Array<ArrayBuffer>);
          await w.close();
        },
        async finish() { return 0; },
      };
    }
    const zip = new ZipWriter();
    return {
      where: `${stem}.zip`,
      async write(dir: string, file: string, data: Uint8Array) { zip.add(`${stem}/${dir}/${file}`, data); },
      async finish() { const b = zip.finish(); download(b, `${stem}.zip`); return b.size; },
    };
  }
  function download(blob: Blob, name: string) {
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }

  async function record() {
    running = true;
    stop = false;
    go.textContent = '■ Stop';
    bar.style.display = '';
    bar.value = 0;
    status.textContent = '';
    env.hold(true);
    const t0 = performance.now();
    const stem = `rdui-${env.name().replace(/[^\w.-]+/g, '_')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
    try {
      const o = opts();
      // (the folder is asked for first, while the click still counts as one)
      const sink = o.exr ? await exrSink(stem) : null;
      const sim = env.sim(), names = env.reagents().map((r) => r.replace(/[^\w.-]+/g, '_'));
      const digits = Math.max(4, String(Math.round(o.seconds * o.fps)).length);
      const saveState = sink && o.exr ? reagentSaver(sink, sim, names, o.exr, digits) : undefined;
      let frames = 0;
      const blob = await recordVideo(env.device, sim, env.view, o, (d, n) => {
        frames = d;
        bar.value = d / n;
        const left = ((performance.now() - t0) / d) * (n - d) / 1000;
        status.textContent = `frame ${d} of ${n}${d < n ? ` · about ${left < 90 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`;
      }, () => stop, env.eachFrame, saveState);
      download(blob, `${stem}.mp4`);
      const zipped = sink ? await sink.finish() : 0;
      const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
      const kept = await keepRecording(blob, {
        file: `${stem}.mp4`, rule: env.name(), date: new Date().toISOString(), seconds: +(frames / o.fps).toFixed(2), frames,
        width: even(sim.width * o.scale), height: even(sim.height * o.scale), size: blob.size, exr: sink?.where,
      });
      status.textContent = `${stop ? 'Stopped early: saved' : 'Saved'} ${(blob.size / 1e6).toFixed(1)} MB in ${((performance.now() - t0) / 1000).toFixed(0)} s`
        + `${kept ? ' (and kept: Old Recordings)' : ''}.` + (sink ? ` The reagent images are in ${sink.where}${zipped ? ` (${(zipped / 1e6).toFixed(1)} MB)` : ''}.` : '');
    } catch (e) {
      status.textContent = e instanceof DOMException && e.name === 'AbortError' ? 'Not recorded: no folder was picked for the reagent images.'
        : `Couldn't record: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      env.hold(false);
      running = false;
      go.textContent = '● Record';
      bar.style.display = 'none';
    }
  }
  /** Each reagent of a field read back, as its own image: EXR raw, or PNG greys over the first frame's range (so a
   *  sequence doesn't flicker), into `dir/<reagent>/<reagent>.<num>.ext` */
  function reagentSaver(sink: { write(dir: string, file: string, data: Uint8Array): Promise<void> }, sim: Simulation, names: string[], kind: 'float' | 'half' | 'png', digits: number, single = false) {
    const S4 = sim.layout.S * 4, cells = sim.width * sim.height;
    const range: [number, number][] = [];
    return async (values: Float32Array, frame: number) => {
      const num = single ? '' : `.${String(frame + 1).padStart(digits, '0')}`;
      await Promise.all(names.map(async (r, k) => {
        const img = new Float32Array(cells);
        for (let c = 0; c < cells; c++) img[c] = values[c * S4 + k];
        if (kind !== 'png') return sink.write(r, `${r}${num}.exr`, await encodeEXR(sim.width, sim.height, img, kind === 'half'));
        if (!range[k]) {
          let lo = Infinity, hi = -Infinity;
          for (const v of img) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
          const pad = (hi - lo) * 0.05 || 1;
          range[k] = Number.isFinite(lo) ? [lo - (single ? 0 : pad), hi + (single ? 0 : pad)] : [0, 1];
        }
        await sink.write(r, `${r}${num}.png`, await greyPng(img, sim.width, sim.height, ...range[k]));
      }));
    };
  }

  // 📷 the picture as the view shows it (the size setting's multiple of the grid), as a PNG, and each reagent too if
  // asked (Dan); ▤ a sequence of them, stepped as the video is, no video
  let busy = false;
  async function stillOrSequence(sequence: boolean) {
    if (running || busy) { if (sequence && busy) stop = true; return; }
    busy = true; stop = false;
    const o = { ...opts(), video: false };
    if (!sequence) { o.seconds = 1; o.fps = 1; }
    const stem = `rdui-${env.name().replace(/[^\w.-]+/g, '_')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
    const t0 = performance.now();
    if (sequence) { seq.textContent = '■ Stop'; bar.style.display = ''; bar.value = 0; }
    status.textContent = '';
    env.hold(true);
    try {
      // (one picture with no reagents: just the PNG downloaded; else a folder, or a zip)
      const sink = sequence || o.exr ? await exrSink(stem) : null;
      const sim = env.sim(), names = env.reagents().map((r) => r.replace(/[^\w.-]+/g, '_'));
      const total = Math.max(1, Math.round(o.seconds * o.fps)), digits = Math.max(4, String(total).length);
      let png: Uint8Array | null = null, frames = 0;
      const beauty = async (img: ImageData, i: number) => {
        const b = await pngOf(img);
        if (!sink) png = b;
        else await sink.write('beauty', sequence ? `beauty.${String(i + 1).padStart(digits, '0')}.png` : 'beauty.png', b);
      };
      await recordVideo(env.device, sim, env.view, o, (d, n) => {
        frames = d;
        if (!sequence) return;
        bar.value = d / n;
        const left = ((performance.now() - t0) / d) * (n - d) / 1000;
        status.textContent = `frame ${d} of ${n}${d < n ? ` · about ${left < 90 ? `${Math.ceil(left)} s` : `${Math.ceil(left / 60)} min`} left` : ''}`;
      }, () => stop, sequence ? env.eachFrame : undefined, sink && o.exr ? reagentSaver(sink, sim, names, o.exr, digits, !sequence) : undefined, beauty);
      if (png) download(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }), `${stem}.png`);
      const zipped = sink ? await sink.finish() : 0;
      status.textContent = sequence
        ? `${stop ? 'Stopped early: saved' : 'Saved'} ${frames} frames${o.exr ? ' and the reagents' : ''} in ${((performance.now() - t0) / 1000).toFixed(0)} s, in ${sink!.where}${zipped ? ` (${(zipped / 1e6).toFixed(1)} MB)` : ''}.`
        : `Saved the image${o.exr ? ` and the reagents, in ${sink!.where}` : ''}.`;
    } catch (e) {
      status.textContent = e instanceof DOMException && e.name === 'AbortError' ? 'Not saved: no folder was picked.'
        : `Couldn't save: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      env.hold(false);
      busy = false;
      seq.textContent = '▤ Image Sequence';
      bar.style.display = 'none';
    }
  }
  const shot = button('📷 Save Image', () => void stillOrSequence(false), 'save the picture as the view shows it, as a PNG (at the size above: a multiple of the grid); with Reagents set, each reagent too, all in a folder you pick (or a zip)');
  const seq = button('▤ Image Sequence', () => void stillOrSequence(true), 'as Record, but each frame saved as a numbered PNG rather than a video (the seconds, frame rate, steps and size above), with each reagent too if Reagents is set: into a folder you pick (or a zip)');
  update();
  const node = section('Record',
    row('seconds', secs), row('frame rate', fps, 'fps'), asSimRow, stepsRow, row('size', scale), row('quality', quality),
    exrRow, info, el('div', { class: 'buttons' }, go, seq, shot,
      button('Old Recordings', () => void openRecordings(), 'watch, save again or delete the recordings kept in this browser, or play a video file from disk')), bar, status);
  // (the sim's steps a frame shown as they change, while the tab's open)
  setInterval(() => { if (node.isConnected && node.offsetParent && asSim.checked && !running && !busy) update(); }, 1000);
  return { node, update };
}

/**
 * A still of the field as the view shows it, `size` pixels on its shorter side and cropped square from the middle, as a
 * WebP: the rule picker's thumbnails (lab/thumbs.mjs calls it through the dev-only `__rduiStill`). Read back the way
 * recordVideo does (a WebGPU canvas can't be trusted headless).
 */
export async function renderStill(device: GPUDevice, sim: Simulation, view: ViewOptions, size: number): Promise<Blob> {
  const c = new OffscreenCanvas(size, size);
  c.getContext('2d')!.putImageData(await stillPixels(device, sim, view, size), 0, 0);
  return await c.convertToBlob({ type: 'image/webp', quality: 0.8 });
}

/** The field as the view shows it, `size` pixels square (renderStill's pixels; auto-brightness measures them too). */
export async function stillPixels(device: GPUDevice, sim: Simulation, view: ViewOptions, size: number): Promise<ImageData> {
  const k = size / Math.min(sim.width, sim.height);
  const width = Math.max(1, Math.round(sim.width * k)), height = Math.max(1, Math.round(sim.height * k));
  const format = navigator.gpu.getPreferredCanvasFormat();
  const target = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const stride = Math.ceil((width * 4) / 256) * 256;
  const readback = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const enc = device.createCommandEncoder();
    sim.render(enc, target.createView(), width, height, view);
    enc.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: stride }, [width, height]);
    device.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(readback.getMappedRange()), img = new ImageData(size, size);
    const x0 = Math.floor((width - size) / 2), y0 = Math.floor((height - size) / 2), bgra = format === 'bgra8unorm';
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const s = (y + y0) * stride + (x + x0) * 4, d = (y * size + x) * 4;
      img.data[d] = src[s + (bgra ? 2 : 0)]; img.data[d + 1] = src[s + 1]; img.data[d + 2] = src[s + (bgra ? 0 : 2)]; img.data[d + 3] = 255;
    }
    readback.unmap();
    return img;
  } finally {
    target.destroy();
    readback.destroy();
  }
}
