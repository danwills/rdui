/**
 * Help for getting the GPU going (Dan, 2026-12-04: rdui is slow on a CPU): what to try when the browser offers no
 * WebGPU at all, or only a software one (SwiftShader, llvmpipe: the sim then runs on the CPU), for the browser and
 * system it's on, with the Chrome launch flags that put WebGPU on the GPU on Linux.
 */
import { el, button } from './ui';

/** The flags that give Chrome WebGPU on the GPU where it isn't on by default (Linux): Vulkan for WebGPU and ANGLE. */
export const CHROME_FLAGS = '--enable-unsafe-webgpu --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan';

/** The adapter's description when it's a software one, else null. */
export function softwareAdapter(adapter: GPUAdapter): string | null {
  const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo & { isFallbackAdapter?: boolean } }).info;
  const desc = [info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(' ');
  const fallback = info?.isFallbackAdapter || (adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter;
  return fallback || /swiftshader|llvmpipe|lavapipe|softpipe|basic render|\bwarp\b/i.test(desc) ? desc || 'software' : null;
}

const ua = navigator.userAgent;
const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const android = /Android/.test(ua);
const chromeos = /CrOS/.test(ua);
const edge = /Edg\//.test(ua);
const PLATFORM = ios ? 'ios' : android ? 'android' : chromeos ? 'chromeos' : /Windows/.test(ua) ? 'windows' : /Macintosh/.test(ua) ? 'mac' : /Linux|X11/.test(ua) ? 'linux' : 'other';

/** A line of code to copy (a flag, a settings page), with a copy button. */
function copyable(text: string) {
  const b = button('copy', () => {
    void navigator.clipboard?.writeText(text).then(() => { b.textContent = 'copied'; setTimeout(() => (b.textContent = 'copy'), 1500); });
  }, 'copy to the clipboard');
  return el('div', { class: 'gpu-copy' }, el('code', {}, text), b);
}
const li = (...c: (Node | string)[]) => el('li', {}, ...c);
const gpuPage = () => copyable(edge ? 'edge://gpu' : 'chrome://gpu');
// (the Chromium browsers' own: their GPU page, the hardware acceleration switch, the blocklist)
const chromeTips = () => [
  li('In Chrome, Edge or Brave, open ', gpuPage(), ' in a new tab: its WebGPU line should say "Hardware accelerated".'),
  li('Turn on hardware acceleration: Settings → System → "Use graphics acceleration when available", then relaunch.'),
  li('If your GPU is on the browser\'s blocklist: ', copyable('chrome://flags/#ignore-gpu-blocklist'), ' → Enabled, then relaunch.'),
];

/** What to try on each system: its title and steps. */
const PLATFORMS: Record<string, [string, () => HTMLElement[]]> = {
  windows: ['Windows', () => [
    li('Use a recent Chrome or Edge (WebGPU is on by default), or Firefox 141 or newer.'),
    ...chromeTips(),
    li('A laptop with two GPUs: Windows Settings → System → Display → Graphics, set your browser to "High performance".'),
    li('Update your graphics drivers (from NVIDIA, AMD or Intel, or Windows Update).'),
  ]],
  mac: ['Mac', () => [
    li('Safari 26 (macOS Tahoe) has WebGPU on: update macOS. On older Safari: Safari → Settings → Advanced → "Show features for web developers", then Develop → Feature Flags → WebGPU.'),
    li('Or use a recent Chrome or Edge, which have WebGPU on by default on a Mac.'),
    ...chromeTips().slice(0, 2),
    li('Firefox is still bringing WebGPU to the Mac: use Safari or Chrome for now.'),
  ]],
  ios: ['iPhone and iPad', () => [
    li('WebGPU is on from iOS / iPadOS 26: update in Settings → General → Software Update. Every browser on an iPhone or iPad uses Safari\'s engine, so this goes for Chrome and Firefox there too.'),
    li('On older versions: Settings → Apps → Safari (or Settings → Safari) → Advanced → Feature Flags → turn on WebGPU, then reload.'),
  ]],
  android: ['Android', () => [
    li('Use Chrome 121 or newer (update it from the Play Store) on Android 12 or newer. Firefox on Android doesn\'t have WebGPU yet.'),
    li('Some phones\' GPUs aren\'t supported yet: ', gpuPage(), ' shows what Chrome found.'),
  ]],
  chromeos: ['ChromeOS', () => [
    li('Update ChromeOS (Settings → About ChromeOS): recent versions have WebGPU on most Chromebooks.'),
    ...chromeTips(),
  ]],
  linux: ['Linux', () => [
    li('Chrome doesn\'t use the GPU for WebGPU on Linux by default yet. Start it with these flags (after ', el('code', {}, 'google-chrome'), ' or ', el('code', {}, 'chromium'), ', in a terminal or your launcher):', copyable(CHROME_FLAGS),
      'or set ', copyable('chrome://flags/#enable-unsafe-webgpu'), ' and ', copyable('chrome://flags/#enable-vulkan'), ' to Enabled and relaunch.'),
    ...chromeTips(),
    li('Keep your graphics drivers up to date (Mesa, or NVIDIA\'s own driver): WebGPU goes through Vulkan.'),
    li('Firefox: try Firefox Nightly with ', copyable('dom.webgpu.enabled'), ' set to true in about:config.'),
  ]],
};

/** What to try: this system's steps first, then anyone's, then every other system's folded away. */
function tips(): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (!window.isSecureContext) out.push(el('p', {}, 'This page isn\'t secure (plain http), and browsers only give WebGPU to https pages or localhost: open it over https.'));
  const mine = PLATFORMS[PLATFORM];
  if (mine) out.push(el('h3', {}, `On ${mine[0]}`), el('ul', {}, ...mine[1]()));
  else out.push(el('ul', {}, li('Try a recent Chrome, Edge or Safari: they have WebGPU on most systems.')));
  out.push(el('h3', {}, 'Anywhere'), el('ul', {},
    li('Remote desktops and virtual machines often have no GPU to offer: run the browser on the machine itself.'),
    li(el('a', { href: 'https://webgpureport.org', target: '_blank', rel: 'noopener' }, 'webgpureport.org'), ' shows what your browser offers.')));
  const others = Object.entries(PLATFORMS).filter(([k]) => k !== PLATFORM);
  out.push(el('details', { class: 'gpu-others' }, el('summary', {}, 'On other systems'),
    ...others.flatMap(([, [title, steps]]) => [el('h3', {}, title), el('ul', {}, ...steps())])));
  return out;
}

/** The full page when there's no WebGPU at all: rdui can't run. */
export function noGpuPage(why?: string): HTMLElement {
  return el('div', { class: 'nogpu' }, el('h2', {}, 'No WebGPU here'),
    el('p', {}, 'rdui runs its simulations on your graphics card with WebGPU, and this browser didn\'t offer it', why ? ` (${why})` : '', '. Things to try:'),
    ...tips());
}

const HIDE = 'rdui.softwareGpuNoteHidden';
/** A note at the top of the panel when WebGPU is software (running on the CPU), unless dismissed for good. */
export function softwareGpuNote(desc: string): HTMLElement | null {
  try { if (localStorage.getItem(HIDE)) return null; } catch { /* no storage: show it */ }
  const note = el('details', { class: 'gpu-note' },
    el('summary', {}, '🐢 Running on the CPU: your browser\'s WebGPU is software (', desc, '), so rdui is much slower than on your graphics card. How to fix it…'),
    ...tips());
  const close = button('✕', () => note.remove(), 'hide this note (it comes back next time)');
  const never = button('don\'t show again', () => { try { localStorage.setItem(HIDE, '1'); } catch { /* fine */ } note.remove(); });
  note.append(el('div', { class: 'buttons' }, never, close));
  return note;
}
