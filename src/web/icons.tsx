// Drawn on a 20 by 20 grid, in the stroke style of Excalidraw.
const PATHS = {
  arrow: '<path d="M4 16 16 4M9 4h7v7"/>',
  back: '<path d="M12 4 6 10l6 6"/>',
  chat: '<path d="M3.5 4.5h13v9H9l-4 3v-3H3.5z"/>',
  check: '<path d="m4 10.5 4 4 8-9"/>',
  clock: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4l3 2"/>',
  close: '<path d="m5 5 10 10M15 5 5 15"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1"/><path d="M4 13V4h9"/>',
  dia: '<path d="M10 3 17 10 10 17 3 10z"/>',
  dl: '<path d="M10 3v10M6 9l4 4 4-4M4 17h12"/>',
  down: '<path d="m5 8 5 5 5-5"/>',
  ell: '<ellipse cx="10" cy="10" rx="7" ry="5.5"/>',
  erase: '<path d="m3 12 7-7 6 6-5 5H7zM8 17h9"/>',
  eye: '<path d="M2.5 10S5.5 5 10 5s7.5 5 7.5 5-3 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2"/>',
  folder: '<path d="M3 5.500h5l1.500 2H17v8H3z"/>',
  frame: '<path d="M6 2v16M14 2v16M2 6h16M2 14h16"/>',
  gear: '<path d="M3 6h8M15 6h2M3 14h2M9 14h8"/><circle cx="13" cy="6" r="2"/><circle cx="7" cy="14" r="2"/>',
  hand: '<path d="M10 3v14M3 10h14M10 3 8 5M10 3l2 2M10 17l-2-2M10 17l2-2M3 10l2-2M3 10l2 2M17 10l-2-2M17 10l-2 2"/>',
  hand2: '<path d="M6 10V6.2a1.2 1.2 0 0 1 2.4 0V9 4.2a1.2 1.2 0 0 1 2.4 0V9 5a1.2 1.2 0 0 1 2.4 0v6 -2.5a1.2 1.2 0 0 1 2.4 0V12a5.5 5.5 0 0 1-5.5 5.5c-2.6 0-3.7-1.3-4.8-3.2L3.6 11.700a1.200 1.200 0 0 1 2.400-.7z"/>',
  image: '<rect x="3" y="4" width="14" height="12" rx="1"/><path d="m3 14 4-4 3 3 3-3 4 4"/>',
  key: '<circle cx="7" cy="13" r="3.500"/><path d="M9.500 10.500 16.500 3.500M13.500 6.500l2 2"/>',
  line: '<path d="M4 16 16 4"/>',
  link: '<path d="M8 12 12 8M9 6l2-2a3.5 3.5 0 0 1 5 5l-2 2M11 14l-2 2a3.5 3.5 0 0 1-5-5l2-2"/>',
  lock: '<rect x="4" y="9" width="12" height="8" rx="1"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="4.5" cy="10" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="15.5" cy="10" r="1.5"/></g>',
  move: '<path d="M3 5.500h5l1.500 2H17v8H3zM8 11.500h5M11 9.500l2 2-2 2"/>',
  next: '<path d="m8 4 6 6-6 6"/>',
  offline: '<path d="M3 8a11 11 0 0 1 14 0M6 11.5a6.5 6.5 0 0 1 8 0M10 15.5v.1M4 17 16 3"/>',
  out: '<path d="M8 4H4v12h4M8 10h9M14 7l3 3-3 3"/>',
  pen: '<path d="m4 16 1-4 8.5-8.5 3 3L8 15z"/>',
  people: '<circle cx="7.500" cy="7" r="3"/><path d="M2 16.500c.5-3 2.700-4.500 5.500-4.500s5 1.500 5.500 4.500M13 4.200a3 3 0 0 1 0 5.600M15 12.300c1.700.7 2.700 2 3 4.200"/>',
  play: '<path d="M6 4v12l10-6z"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  rect: '<rect x="3.5" y="5" width="13" height="10" rx="1"/>',
  redo: '<path d="m13 5 3.5 3.5L13 12M16 8.5H8a4 4 0 0 0 0 8h4"/>',
  search: '<circle cx="9" cy="9" r="5.5"/><path d="M13.2 13.2 17 17"/>',
  select: '<path d="M5 3.5 15.5 9.6 10.8 11 8.6 15.6z"/>',
  shapes: '<rect x="3" y="3" width="7" height="7"/><circle cx="13.5" cy="13.5" r="3.7"/>',
  share: '<circle cx="5" cy="10" r="2"/><circle cx="15" cy="5" r="2"/><circle cx="15" cy="15" r="2"/><path d="m7 9 6-3M7 11l6 3"/>',
  side: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M12.500 4v12"/>',
  spark: '<path d="M10 3v5M10 12v5M3 10h5M12 10h5"/>',
  sticky: '<path d="M4 4h12v8l-4 4H4zM12 16v-4h4"/>',
  sun: '<circle cx="10" cy="10" r="3.5"/><path d="M10 2.500v1.500M10 16v1.500M2.500 10H4M16 10h1.500M4.700 4.700l1 1M14.300 14.300l1 1M4.700 15.300l1-1M14.300 5.700l1-1"/>',
  text: '<path d="M4 5h12M10 5v11"/>',
  trash: '<path d="M4 6h12M8 6V4h4v2M5.5 6l.8 11h7.4l.8-11"/>',
  undo: '<path d="M7 5 3.5 8.5 7 12M4 8.5h8a4 4 0 0 1 0 8H8"/>',
  upload: '<path d="M10 13V3M6 7l4-4 4 4M4 17h12"/>',
  warn: '<path d="M10 3.500 17.500 16.500h-15zM10 8.500v4M10 14.500v.1"/>',
} as const
export type IconName = keyof typeof PATHS

export const Icon = ({ name, size = 18 }: { readonly name: IconName; readonly size?: number }) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="icon"
    // biome-ignore lint/security/noDangerouslySetInnerHtml: constant markup from this file
    dangerouslySetInnerHTML={{ __html: PATHS[name] }}
  />
)

export const Mark = ({ size = 30 }: { readonly size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 30 30" fill="none" strokeLinecap="round" strokeLinejoin="round" className="icon">
    <path d="M4 22c5-13 9-17 11-15s-6 13-3 14 7-11 10-10-3 9 0 10 3-1 4-2" stroke="#6965db" strokeWidth="3.4" />
  </svg>
)
