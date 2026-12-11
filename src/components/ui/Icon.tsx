import type { ReactElement, SVGProps } from 'react';

/** 内联 SVG 图标集（Lucide 风格，stroke=currentColor）。禁 emoji 当图标（铁律 10 / ui-ux-pro-max）。 */
export type IconName =
  | 'compass' | 'message' | 'gauge' | 'book' | 'bookmark' | 'network' | 'settings'
  | 'arrow-left' | 'refresh' | 'search' | 'plus' | 'x' | 'check' | 'chevron-right' | 'chevron-down'
  | 'download' | 'upload' | 'sparkles' | 'alert' | 'info' | 'loader' | 'arrow-down' | 'link'
  | 'repeat' | 'zap' | 'corner-up-left' | 'external' | 'trash' | 'eye' | 'eye-off' | 'database' | 'layers' | 'home'
  | 'tent' | 'campfire' | 'lantern' | 'flag' | 'footprints' | 'chest' | 'leaf' | 'mountain' | 'signpost' | 'map'
  | 'star' | 'coin' | 'code' | 'sigma' | 'flask' | 'globe' | 'heart' | 'palette' | 'scroll' | 'chart' | 'atom'
  | 'bookmark-plus' | 'bookmark-check' | 'copy';

const PATHS: Record<IconName, ReactElement> = {
  tent: (<><path d="M3.5 21 12 4l8.5 17" /><path d="M12 13l4 8" /><path d="M12 13l-4 8" /><path d="M2 21h20" /></>),
  campfire: (<><path d="M12 3c1.5 3-2.5 4.5-2.5 8a4.5 4.5 0 0 0 9 0c0-2-1-3.5-2-4.5 0 2-1 2.5-1.5 2.5.5-2-.5-4.5-3-6z" /><path d="m5 21 14-3" /><path d="m5 18 14 3" /></>),
  lantern: (<><path d="M9 3h6" /><path d="M12 3v3" /><path d="M8 6h8l1 5a5 5 0 0 1-10 0z" /><path d="M12 16v3" /><path d="M10 21h4" /></>),
  flag: (<><path d="M4 22V4" /><path d="M4 4h13l-2.5 4L17 12H4" /></>),
  footprints: (<><path d="M4 16v-2.4C4 11.6 5.6 10 7.5 10S11 11.6 11 13.6V16" /><path d="M4 16h7v1.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M13 10V7.6C13 5.6 14.6 4 16.5 4S20 5.6 20 7.6V10" /><path d="M13 10h7v1.5a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2z" /></>),
  chest: (<><rect x="3" y="8" width="18" height="12" rx="2" /><path d="M3 12h18" /><path d="M12 10v4" /><path d="M5 8V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v2" /></>),
  leaf: (<><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z" /><path d="M2 21c0-3 1.9-5.5 5-6" /></>),
  mountain: (<><path d="m8 3 4 8 5-5 5 15H2z" /><path d="M4.1 15h15.8" /></>),
  signpost: (<><path d="M12 3v18" /><path d="M5 8h11l3 2.5L16 13H5z" /><path d="M19 15H8l-3 2.5L8 20h11z" /></>),
  map: (<><path d="M9 3 3 5v16l6-2 6 2 6-2V3l-6 2z" /><path d="M9 3v16" /><path d="M15 5v16" /></>),
  star: (<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z" />),
  coin: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v10" /><path d="M15.5 9.5c-.8-1-2-1.5-3.5-1.5-2 0-3.5 1-3.5 2.5S10 13 12 13s3.5 1 3.5 2.5-1.5 2.5-3.5 2.5c-1.5 0-2.7-.5-3.5-1.5" /></>),
  code: (<><path d="m16 18 6-6-6-6" /><path d="m8 6-6 6 6 6" /></>),
  sigma: (<><path d="M18 7V5H6l6 7-6 7h12v-2" /></>),
  flask: (<><path d="M10 2v6L4.5 18a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 8V2" /><path d="M8.5 2h7" /><path d="M7 15h10" /></>),
  globe: (<><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></>),
  heart: (<path d="M19 14c1.5-1.5 3-3.3 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.2 1.5 4 3 5.5l7 7z" />),
  palette: (<><circle cx="13.5" cy="6.5" r=".5" /><circle cx="17.5" cy="10.5" r=".5" /><circle cx="8.5" cy="7.5" r=".5" /><circle cx="6.5" cy="12.5" r=".5" /><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.8-.7 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17c2.8 0 5-2.2 5-5C22 6 17.5 2 12 2z" /></>),
  scroll: (<><path d="M19 17V5a2 2 0 0 0-2-2H4" /><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3" /></>),
  chart: (<><path d="M3 3v18h18" /><path d="M7 15v3" /><path d="M12 10v8" /><path d="M17 6v12" /></>),
  atom: (<><circle cx="12" cy="12" r="1.5" /><path d="M20.2 20.2c2-2-.1-7.3-4.6-11.8S5.8 1.8 3.8 3.8s.1 7.3 4.6 11.8 9.8 6.6 11.8 4.6z" /><path d="M3.8 20.2c-2-2 .1-7.3 4.6-11.8S18.2 1.8 20.2 3.8s-.1 7.3-4.6 11.8-9.8 6.6-11.8 4.6z" /></>),
  compass: (<><circle cx="12" cy="12" r="10" /><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" /></>),
  message: (<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />),
  gauge: (<><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></>),
  book: (<><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" /></>),
  bookmark: (<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />),
  network: (<><rect x="16" y="16" width="6" height="6" rx="1" /><rect x="2" y="16" width="6" height="6" rx="1" /><rect x="9" y="2" width="6" height="6" rx="1" /><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" /><path d="M12 12V8" /></>),
  settings: (<><path d="M20 7h-9" /><path d="M14 17H5" /><circle cx="17" cy="17" r="3" /><circle cx="7" cy="7" r="3" /></>),
  'arrow-left': (<><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></>),
  refresh: (<><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></>),
  search: (<><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>),
  plus: (<><path d="M5 12h14" /><path d="M12 5v14" /></>),
  x: (<><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>),
  check: (<path d="M20 6 9 17l-5-5" />),
  'chevron-right': (<path d="m9 18 6-6-6-6" />),
  'chevron-down': (<path d="m6 9 6 6 6-6" />),
  download: (<><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></>),
  upload: (<><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></>),
  sparkles: (<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3z" />),
  alert: (<><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>),
  info: (<><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></>),
  loader: (<><path d="M12 2v4" /><path d="m16.2 7.8 2.9-2.9" /><path d="M18 12h4" /><path d="m16.2 16.2 2.9 2.9" /><path d="M12 18v4" /><path d="m4.9 19.1 2.9-2.9" /><path d="M2 12h4" /><path d="m4.9 4.9 2.9 2.9" /></>),
  'arrow-down': (<><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></>),
  link: (<><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>),
  copy: (<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>),
  repeat: (<><path d="m17 2 4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" /><path d="m7 22-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" /></>),
  zap: (<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />),
  'corner-up-left': (<><polyline points="9 14 4 9 9 4" /><path d="M20 20v-7a4 4 0 0 0-4-4H4" /></>),
  external: (<><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></>),
  trash: (<><path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>),
  eye: (<><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7" /><circle cx="12" cy="12" r="3" /></>),
  'eye-off': (<><path d="M10.73 5.08A10.74 10.74 0 0 1 21.94 11a1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.44 2.49" /><path d="M14.08 14.16a3 3 0 0 1-4.24-4.24" /><path d="M17.48 17.5a10.75 10.75 0 0 1-15.42-5.15 1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14" /><path d="m2 2 20 20" /></>),
  database: (<><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14a9 3 0 0 0 18 0V5" /><path d="M3 12a9 3 0 0 0 18 0" /></>),
  layers: (<><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" /><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" /></>),
  home: (<><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></>),
  // 想学书签（m09891）：bookmark 已被术语库占用，这里用「书签+加号 / 书签+对勾」区分「收进来 / 已收藏」
  'bookmark-plus': (<><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /><path d="M12 7v6" /><path d="M15 10H9" /></>),
  'bookmark-check': (<><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /><path d="m9 10 2 2 4-4" /></>),
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 18, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}
