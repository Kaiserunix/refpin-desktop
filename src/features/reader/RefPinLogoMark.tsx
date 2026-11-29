import { memo, useId, type Ref } from 'react';
import clsx from 'clsx';

export type RefPinLogoState = 'empty' | 'hovering' | 'entering';

export interface RefPinLogoMarkProps {
  variant?: 'hero' | 'micro';
  state?: RefPinLogoState;
  className?: string;
  svgRef?: Ref<SVGSVGElement>;
  slotRef?: Ref<SVGRectElement>;
  ariaLabel?: string;
}

/**
 * RefPin brand mark (Logo D — Luminous Optical Glass Ribbon R):
 * - `variant="hero"`: Hollow glass R at idle (`empty`), wings spread on PDF drag (`hovering`),
 *   and inner glowing reading page locks in with 3 illuminated lines + gold pin ripple (`entering`).
 * - `variant="micro"`: Crisp filled optical emblem for TabBar & headers.
 */
export const RefPinLogoMark = memo(function RefPinLogoMark({
  variant = 'hero',
  state,
  className,
  svgRef,
  slotRef,
  ariaLabel,
}: RefPinLogoMarkProps) {
  const uid = useId().replace(/:/g, '');
  const resolvedState: RefPinLogoState = state ?? (variant === 'micro' ? 'entering' : 'empty');

  if (variant === 'micro') {
    return (
      <svg
        ref={svgRef}
        viewBox="0 0 200 200"
        fill="none"
        aria-hidden={ariaLabel ? undefined : true}
        aria-label={ariaLabel}
        className={clsx('shrink-0 overflow-visible', className)}
      >
        <defs>
          <linearGradient id={`m-ivory-${uid}`} x1="38" y1="34" x2="108" y2="164" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--logo-ivory-hi)" stopOpacity="0.64" />
            <stop offset="100%" stopColor="var(--logo-ivory-mid)" stopOpacity="0.22" />
          </linearGradient>
          <linearGradient id={`m-amber-${uid}`} x1="56" y1="30" x2="154" y2="166" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--logo-amber-hi)" stopOpacity="0.45" />
            <stop offset="100%" stopColor="var(--logo-amber-mid)" stopOpacity="0.72" />
          </linearGradient>
          <linearGradient id={`m-core-${uid}`} x1="74" y1="70" x2="128" y2="132" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--logo-core-hi)" />
            <stop offset="100%" stopColor="var(--logo-core-lo)" />
          </linearGradient>
        </defs>
        <path
          d="M52 34 H116 C142 34 156 50 156 76 C156 99 141 115 116 118 L151 162 C153 165 150 168 146 168 H126 C122 168 120 166 117 162 L85 119 C72 116 62 111 52 104 Z"
          fill={`url(#m-amber-${uid})`}
          stroke="var(--logo-amber-hi)"
          strokeWidth="4.5"
          strokeLinejoin="round"
        />
        <path
          d="M74 71 H108 C117 71 124 78 124 87 V126 C124 129 121 131 118 131 H88 C79 131 74 124 74 115 Z"
          fill={`url(#m-core-${uid})`}
        />
        <line x1="84" y1="90" x2="114" y2="90" stroke="var(--logo-line)" strokeWidth="4.5" strokeLinecap="round" />
        <line x1="84" y1="103" x2="110" y2="103" stroke="var(--logo-line)" strokeWidth="4.5" strokeLinecap="round" />
        <path
          d="M52 34 C48 34 45 37 45 41 V159 C45 164 49 168 54 168 H92 C96 168 99 165 99 161 V136 C82 128 69 116 59 102 C71 90 86 79 104 71 L52 34 Z"
          fill={`url(#m-ivory-${uid})`}
          stroke="var(--logo-ivory-hi)"
          strokeWidth="4.5"
          strokeLinejoin="round"
        />
        <circle cx="146" cy="47" r="10.5" fill="var(--logo-amber-hi)" />
      </svg>
    );
  }

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 200 200"
      fill="none"
      data-logo-state={resolvedState}
      aria-hidden={ariaLabel ? undefined : true}
      aria-label={ariaLabel}
      className={clsx('refpin-logo-hero overflow-visible', className)}
    >
      <defs>
        <linearGradient id={`ivory-fill-${uid}`} x1="38" y1="34" x2="108" y2="162" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--logo-ivory-hi)" stopOpacity="0.42" />
          <stop offset="50%" stopColor="var(--logo-ivory-mid)" stopOpacity="0.22" />
          <stop offset="100%" stopColor="var(--logo-ivory-lo)" stopOpacity="0.12" />
        </linearGradient>
        <linearGradient id={`ivory-edge-${uid}`} x1="42" y1="32" x2="96" y2="164" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--logo-ivory-hi)" />
          <stop offset="60%" stopColor="var(--logo-ivory-mid)" />
          <stop offset="100%" stopColor="var(--logo-ivory-hi)" stopOpacity="0.72" />
        </linearGradient>
        <linearGradient id={`amber-fill-${uid}`} x1="56" y1="30" x2="154" y2="166" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--logo-amber-hi)" stopOpacity="0.18" />
          <stop offset="45%" stopColor="var(--logo-amber-mid)" stopOpacity="0.44" />
          <stop offset="100%" stopColor="var(--logo-amber-lo)" stopOpacity="0.26" />
        </linearGradient>
        <linearGradient id={`amber-edge-${uid}`} x1="48" y1="30" x2="156" y2="160" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--logo-ivory-hi)" stopOpacity="0.86" />
          <stop offset="35%" stopColor="var(--logo-amber-hi)" />
          <stop offset="100%" stopColor="var(--logo-amber-mid)" />
        </linearGradient>
        <linearGradient id={`core-fill-${uid}`} x1="74" y1="70" x2="128" y2="132" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--logo-core-hi)" />
          <stop offset="100%" stopColor="var(--logo-core-lo)" />
        </linearGradient>
        <radialGradient id={`orb-grad-${uid}`} cx="38%" cy="34%" r="65%">
          <stop offset="0%" stopColor="#fff8e4" />
          <stop offset="45%" stopColor="#f6c46a" />
          <stop offset="100%" stopColor="#c47a1c" />
        </radialGradient>
        <radialGradient id={`orb-glow-${uid}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#f7c86e" stopOpacity="0.72" />
          <stop offset="100%" stopColor="#f7c86e" stopOpacity="0" />
        </radialGradient>
      </defs>

      <g className="refpin-logo-shell">
        {/* Soft lock-in light bloom on paper entry */}
        <circle className="refpin-logo-bloom" cx="100" cy="100" r="68" fill={`url(#orb-glow-${uid})`} />

        {/* Back layer: Amber Glass R Ribbon (hollow center) */}
        <g className="refpin-logo-wing-right">
          <path
            d="M52 34 H116 C142 34 156 50 156 76 C156 99 141 115 116 118 L151 162 C153 165 150 168 146 168 H126 C122 168 120 166 117 162 L85 119 C72 116 62 111 52 104 Z"
            fill={`url(#amber-fill-${uid})`}
          />
          <path
            d="M52 38 C78 52 108 60 146 47 C154 62 152 84 139 98 C121 116 86 122 52 156"
            stroke={`url(#amber-edge-${uid})`}
            strokeOpacity="0.48"
            strokeWidth="1.25"
            fill="none"
          />
          <path
            d="M52 34 H116 C142 34 156 50 156 76 C156 99 141 115 116 118 L151 162 C153 165 150 168 146 168 H126 C122 168 120 166 117 162 L85 119"
            stroke={`url(#amber-edge-${uid})`}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </g>

        {/* Exact flight landing target rect (invisible measurement anchor) */}
        <rect
          ref={slotRef}
          x="74"
          y="71"
          width="50"
          height="60"
          rx="12"
          fill="transparent"
          stroke="none"
        />

        {/* Delicate hollow cradle outline (visible only while dragging PDF) */}
        <path
          className="refpin-logo-slot"
          d="M74 71 H108 C117 71 124 78 124 87 V126 C124 129 121 131 118 131 H88 C79 131 74 124 74 115 Z"
          stroke="var(--logo-slot-stroke)"
          strokeWidth="1.25"
          strokeDasharray="3 3"
          fill="none"
        />

        {/* Inner floating reading page core (empty -> lights up when paper flies in) */}
        <g className="refpin-logo-core">
          <path
            d="M74 71 H108 C117 71 124 78 124 87 V126 C124 129 121 131 118 131 H88 C79 131 74 124 74 115 Z"
            fill={`url(#core-fill-${uid})`}
          />
          <path
            d="M74 71 H108 C117 71 124 78 124 87 V126 C124 129 121 131 118 131 H88 C79 131 74 124 74 115 Z"
            stroke="var(--logo-amber-hi)"
            strokeOpacity="0.72"
            strokeWidth="1.15"
            fill="none"
          />
          <line
            className="refpin-logo-line refpin-logo-line-1"
            x1="83"
            y1="88"
            x2="115"
            y2="88"
            stroke="var(--logo-line)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <line
            className="refpin-logo-line refpin-logo-line-2"
            x1="83"
            y1="99"
            x2="115"
            y2="99"
            stroke="var(--logo-line)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <line
            className="refpin-logo-line refpin-logo-line-3"
            x1="83"
            y1="110"
            x2="108"
            y2="110"
            stroke="var(--logo-line)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </g>

        {/* Front layer: Frosted Ivory Glass Vertical Spine */}
        <g className="refpin-logo-wing-left">
          <path
            d="M52 34 C48 34 45 37 45 41 V159 C45 164 49 168 54 168 H92 C96 168 99 165 99 161 V136 C82 128 69 116 59 102 C71 90 86 79 104 71 L52 34 Z"
            fill={`url(#ivory-fill-${uid})`}
          />
          <path
            d="M52 34 C48 34 45 37 45 41 V159 C45 164 49 168 54 168 H92 C96 168 99 165 99 161 V136"
            stroke={`url(#ivory-edge-${uid})`}
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M52 35 L103 71"
            stroke="var(--logo-ivory-hi)"
            strokeOpacity="0.72"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </g>

        {/* Upper-right precision gold pin orb */}
        <g className="refpin-logo-orb">
          <circle
            className="refpin-logo-ripple"
            cx="146"
            cy="47"
            r="7"
            stroke="var(--logo-amber-hi)"
            strokeWidth="1.4"
            fill="none"
          />
          <circle cx="146" cy="47" r="13" fill={`url(#orb-glow-${uid})`} opacity="0.56" />
          <circle cx="146" cy="47" r="5" fill={`url(#orb-grad-${uid})`} />
          <circle cx="144.4" cy="45.2" r="1.4" fill="#ffffff" opacity="0.82" />
        </g>
      </g>
    </svg>
  );
});

/**
 * Translucent glowing paper card that trails the cursor while dragging a PDF over the window,
 * then flies along a parabolic arc into Logo D's hollow core slot when dropped anywhere outside R.
 */
export const RefPinGhostPaper = memo(function RefPinGhostPaper({
  label,
}: {
  label?: string;
}) {
  const uid = useId().replace(/:/g, '');
  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 64 76"
        fill="none"
        aria-hidden="true"
        className="h-[68px] w-[56px] overflow-visible drop-shadow-[0_10px_24px_rgba(245,158,11,0.34)]"
      >
        <defs>
          <linearGradient id={`ghost-fill-${uid}`} x1="8" y1="6" x2="56" y2="70" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--logo-core-hi)" />
            <stop offset="100%" stopColor="var(--logo-core-lo)" />
          </linearGradient>
        </defs>
        <path
          d="M8 10 C8 6.7 10.7 4 14 4 H41 L56 19 V66 C56 69.3 53.3 72 50 72 H14 C10.7 72 8 69.3 8 66 Z"
          fill={`url(#ghost-fill-${uid})`}
          stroke="var(--logo-amber-hi)"
          strokeWidth="1.6"
        />
        <path
          d="M41 4 V16 C41 17.7 42.3 19 44 19 H56"
          stroke="var(--logo-line)"
          strokeOpacity="0.72"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <line x1="17" y1="32" x2="45" y2="32" stroke="var(--logo-line)" strokeWidth="2.4" strokeLinecap="round" strokeOpacity="0.92" />
        <line x1="17" y1="43" x2="45" y2="43" stroke="var(--logo-line)" strokeWidth="2.4" strokeLinecap="round" strokeOpacity="0.86" />
        <line x1="17" y1="54" x2="36" y2="54" stroke="var(--logo-line)" strokeWidth="2.4" strokeLinecap="round" strokeOpacity="0.76" />
      </svg>
      {label && (
        <span className="mt-1 max-w-[140px] truncate rounded-full border border-paper-goldborder/70 bg-paper-card/90 px-2 py-0.5 text-[10px] font-medium text-paper-ink shadow-sm backdrop-blur-sm">
          {label}
        </span>
      )}
    </div>
  );
});
