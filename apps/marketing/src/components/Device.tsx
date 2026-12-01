import Image from "next/image";
import type { CSSProperties, ReactNode } from "react";
import type { Screen } from "@/content/screens";
import type { Locale } from "@/lib/site";

/**
 * Device frames for real RMS screenshots. Frames are plain bezels in the product's ink colour; the screenshot is the
 * subject. `sizes` must describe the rendered width so next/image serves a sharp but small file.
 */
type FrameProps = {
  screen: Screen;
  locale: Locale;
  sizes: string;
  priority?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Decorative duplicate of an image described elsewhere: empty alt. */
  decorative?: boolean;
};

function Shot({ screen, locale, sizes, priority, decorative }: FrameProps) {
  return (
    <Image
      src={screen.src}
      width={screen.width}
      height={screen.height}
      alt={decorative ? "" : screen.alt[locale]}
      sizes={sizes}
      quality={90}
      priority={priority ?? false}
    />
  );
}

export function Phone(props: FrameProps) {
  return (
    <div className={`device device-phone ${props.className ?? ""}`} style={props.style}>
      <div className="device-screen">
        <Shot {...props} />
      </div>
    </div>
  );
}

export function Tablet(props: FrameProps) {
  return (
    <div className={`device device-tablet ${props.className ?? ""}`} style={props.style}>
      <div className="device-screen">
        <Shot {...props} />
      </div>
    </div>
  );
}

/** Wall/stand display (kitchen). */
export function Display(props: FrameProps) {
  return (
    <div className={`device device-display ${props.className ?? ""}`} style={props.style}>
      <div className="device-screen">
        <Shot {...props} />
      </div>
    </div>
  );
}

/** Browser window for admin screens used on a PC. The address shows the proposed app hostname. */
export function Window(props: FrameProps & { url?: string }) {
  return (
    <div className={`window ${props.className ?? ""}`} style={props.style}>
      <div className="window-bar" aria-hidden="true">
        <i />
        <i />
        <i />
        <span className="window-url">{props.url ?? "app.insyokuten.jp"}</span>
      </div>
      <Shot {...props} />
    </div>
  );
}

/** A framed close-up crop of a real screen. */
export function Tile(props: FrameProps & { children?: ReactNode }) {
  return (
    <div className={`tile ${props.className ?? ""}`} style={props.style}>
      <Shot {...props} />
      {props.children}
    </div>
  );
}
