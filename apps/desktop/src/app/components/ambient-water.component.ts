import { ChangeDetectionStrategy, Component } from '@angular/core';

interface AmbientBubble {
  x: number;
  size: number;
  duration: number;
  delay: number;
  sway: number;
  swayDuration: number;
  opacity: number;
}

/**
 * Decorative backdrop: slow caustic light plus rising bubbles. Everything is
 * colour-driven by the --water-* tokens (so it follows theme + accent), only
 * animates transform/opacity, never takes pointer events, and is static under
 * prefers-reduced-motion.
 */
@Component({
  selector: 'sc-ambient-water',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="water" aria-hidden="true">
      <div class="water__caustics water__caustics--a"></div>
      <div class="water__caustics water__caustics--b"></div>
      @for (bubble of bubbles; track $index) {
        <span
          class="water__bubble"
          [style.--x]="bubble.x + '%'"
          [style.--s]="bubble.size + 'px'"
          [style.--dur]="bubble.duration + 's'"
          [style.--delay]="'-' + bubble.delay + 's'"
          [style.--sway]="bubble.sway + 'px'"
          [style.--sway-dur]="bubble.swayDuration + 's'"
          [style.--o]="bubble.opacity"
        >
          <span class="water__bubble-body"></span>
        </span>
      }
    </div>
  `,
  styles: [
    `
      :host {
        position: fixed;
        inset: 0;
        z-index: 0;
        overflow: hidden;
        pointer-events: none;
        contain: strict;
      }
      .water {
        position: absolute;
        inset: 0;
        transition: opacity 400ms ease;
      }
      :host-context([data-view='settings']) .water {
        opacity: 0.4;
      }
      .water__caustics {
        position: absolute;
        inset: -25%;
        will-change: transform;
      }
      .water__caustics--a {
        background:
          radial-gradient(ellipse 260px 120px at 20% 30%, var(--water-caustic), transparent 70%),
          radial-gradient(ellipse 340px 150px at 70% 20%, var(--water-caustic-2), transparent 70%),
          radial-gradient(ellipse 300px 140px at 45% 75%, var(--water-caustic), transparent 70%),
          radial-gradient(ellipse 220px 100px at 88% 70%, var(--water-caustic-2), transparent 70%);
        animation: water-drift-a 38s ease-in-out infinite alternate;
      }
      .water__caustics--b {
        background:
          radial-gradient(ellipse 200px 90px at 10% 80%, var(--water-caustic-2), transparent 70%),
          radial-gradient(ellipse 280px 120px at 60% 50%, var(--water-caustic), transparent 70%),
          radial-gradient(ellipse 240px 110px at 85% 12%, var(--water-caustic), transparent 70%);
        animation: water-drift-b 52s ease-in-out infinite alternate;
      }
      .water__bubble {
        position: absolute;
        left: var(--x);
        bottom: calc(var(--s) * -1.5);
        width: var(--s);
        height: var(--s);
        opacity: var(--o, 0.7);
        will-change: transform;
        animation: water-rise var(--dur, 24s) linear var(--delay, 0s) infinite;
      }
      .water__bubble-body {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        background:
          radial-gradient(circle at 30% 26%, var(--water-bubble-glint) 0 7%, transparent 16%),
          radial-gradient(circle at 50% 50%, transparent 58%, var(--water-bubble-fill) 100%),
          var(--water-bubble-fill);
        border: 1.5px solid var(--water-bubble-rim);
        box-shadow:
          0 0 14px var(--water-bubble-glow),
          inset -3px -4px 8px var(--water-bubble-glow);
        animation: water-sway var(--sway-dur, 6s) ease-in-out infinite alternate;
        will-change: transform;
      }
      @keyframes water-rise {
        0% {
          transform: translate3d(0, 0, 0) scale(0.85);
          opacity: 0;
        }
        8% {
          opacity: var(--o, 0.7);
        }
        88% {
          opacity: var(--o, 0.7);
        }
        100% {
          transform: translate3d(0, calc(-100vh - var(--s) * 3), 0) scale(1.1);
          opacity: 0;
        }
      }
      @keyframes water-sway {
        from {
          transform: translate3d(calc(var(--sway) * -1), 0, 0) scale(1, 1.04);
        }
        to {
          transform: translate3d(var(--sway), 0, 0) scale(1.05, 0.97);
        }
      }
      @keyframes water-drift-a {
        from {
          transform: translate3d(-4%, -2%, 0) scale(1);
        }
        to {
          transform: translate3d(5%, 4%, 0) scale(1.08);
        }
      }
      @keyframes water-drift-b {
        from {
          transform: translate3d(4%, 3%, 0) scale(1.05);
        }
        to {
          transform: translate3d(-5%, -3%, 0) scale(0.97);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .water__caustics,
        .water__bubble,
        .water__bubble-body {
          animation: none;
        }
        .water__bubble {
          bottom: auto;
          top: calc(18% + var(--s) * 1.7);
          opacity: calc(var(--o, 0.7) * 0.55);
        }
      }
      @media (forced-colors: active) {
        :host {
          display: none;
        }
      }
    `,
  ],
})
export class AmbientWaterComponent {
  protected readonly bubbles: AmbientBubble[] = Array.from({ length: 22 }, (_, i) => {
    const size = 18 + ((i * 17) % 58);
    return {
      x: (i * 37 + 5) % 96,
      size,
      duration: 16 + ((i * 7) % 15),
      delay: (i * 5.3) % 24,
      sway: 8 + ((i * 5) % 16),
      swayDuration: 3.5 + ((i * 3) % 5),
      opacity: Math.round((0.55 + ((i * 11) % 35) / 100) * 100) / 100,
    };
  });
}
