import { CHECKER_FAILED_LABEL } from "@/features/view-team-scoreboard/lib/serviceVizRenderer";
import { DEMO_MODE } from "@/app/demo/mode";
import { serviceClipKey } from "@/features/view-team-scoreboard/lib/serviceClips";
import { assets } from "@/features/view-team-scoreboard/lib/serviceMedia";
import grain from "@/features/view-team-scoreboard/media/no-data.png";

type Item = {
  svc: {
    name: string
  };
  info: {
    status: string
  };
};

function clipFor({ svc, info }: Item) {
  const status = info.status;
  // The aggregate monitor shows a partial result when teams disagree.
  const variant = status === "UP" || status === "DOWN" ? status
    : status === "MIXED" || status === "MUMBLE" || status === "CORRUPT" ? "MUMBLE" : "UNKNOWN";
  return serviceClipKey(svc.name, variant, DEMO_MODE);
}

// One decoder per broadcast canvas. Reuse the blurred posters across frames.
export class ServiceFilm {
  private readonly video = document.createElement("video");
  private readonly posters = new Map<string, HTMLCanvasElement>();
  private readonly noise = new Image();
  private index = 0;
  private key: string | null = null;
  private started = performance.now();
  private movingSince = 0;
  private failed = false;
  private motion = false;

  private readonly advanceTeam?: () => void;

  constructor(advanceTeam?: () => void) {
    this.advanceTeam = advanceTeam;
    this.video.muted = true;
    this.video.playsInline = true;
    this.noise.src = grain;
    document.addEventListener("visibilitychange", this.visibility);
  }

  private visibility = () => {
    if (document.hidden) {
      this.video.pause();
    } else if (this.key && this.motion && !this.video.ended) {
      this.play();
    }
  };

  private play() {
    const key = this.key;
    void this.video.play().catch((error: DOMException) => {
      if (this.key === key && error.name !== "AbortError") {
        this.failed = true;
      }
    });
  }

  private unload() {
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
    this.key = null;
  }

  dispose() {
    document.removeEventListener("visibilitychange", this.visibility);
    this.unload();
    this.posters.clear();
  }

  private poster(key: string) {
    const cached = this.posters.get(key);
    if (cached) {
      return cached;
    }

    const frame = document.createElement("canvas");
    frame.width = 320;
    frame.height = 180;
    const image = new Image();
    image.onload = () => {
      const ctx = frame.getContext("2d");
      if (ctx) {
        ctx.filter = "blur(3px)";
        ctx.drawImage(image, -6, -4, 332, 188);
      }
    };
    image.src = assets[`../media/${key}.webp`];
    this.posters.set(key, frame);
    return frame;
  }

  update(items: Item[], motion: boolean, transitionSeconds: number) {
    if (!items.length || !items.some(({ svc }) => serviceClipKey(svc.name, "UP", DEMO_MODE))) {
      if (this.key) {
        this.unload();
      }

      return null;
    }

    const now = performance.now();
    const video = this.video;
    if (this.motion !== motion) {
      this.started = now;
    }

    this.motion = motion;
    this.index %= items.length;
    if (this.movingSince) {
      const fraction = (now - this.movingSince) / (transitionSeconds * 1000);
      if (fraction < 1 && motion) {
        const eased = fraction < 0.5 ? 4 * fraction ** 3 : 1 - (-2 * fraction + 2) ** 3 / 2;
        return {
          pos: this.index + eased,
          progress: 1,
          moving: true
        };
      }

      this.index = (this.index + 1) % items.length;
      this.movingSince = 0;
      this.started = now;
    }

    // Reduced motion keeps the broadcast schedule but uses stills and direct cuts.
    if (!motion) {
      if (this.key) {
        this.unload();
      }

      if (!document.hidden && now - this.started >= 15_000) {
        this.started = now;
        this.index = (this.index + 1) % items.length;
        this.advanceTeam?.();
      }

      return {
        pos: this.index,
        progress: 0,
        moving: false,
      };
    }

    const next = clipFor(items[this.index]);
    if (next !== this.key) {
      this.unload();
      this.started = now;
      this.failed = false;
      this.key = next;
      if (next) {
        video.src = assets[`../media/${next}.mp4`];
        if (!document.hidden) {
          this.play();
        }
      }
    }

    const playable = this.key && !this.failed && !video.error;
    const progress = playable
      ? video.duration > 0 ? video.currentTime / video.duration : 0
      : Math.min(1, (now - this.started) / 5200);
    if (!document.hidden && (playable ? video.ended : progress >= 1)) {
      this.movingSince = now;
      this.advanceTeam?.();
      this.unload();
    }

    return {
      pos: this.index,
      progress,
      moving: false
    };
  }

  draw(ctx: CanvasRenderingContext2D, item: Item, index: number, y: number, w: number, h: number) {
    const key = clipFor(item);
    if (key) {
      const live = index === this.index && key === this.key && !this.video.paused &&
        !this.video.seeking && this.video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
      if (live) {
        ctx.drawImage(this.video, 0, y, w, h);
      } else {
        // The cached poster is already blurred. Expensive resampling of every
        // background card competes with live video on large broadcast screens.
        const quality = ctx.imageSmoothingQuality;
        ctx.imageSmoothingQuality = "medium";
        ctx.drawImage(this.poster(key), 0, y, w, h);
        ctx.imageSmoothingQuality = quality;
      }

      return true;
    }

    if (item.info.status !== CHECKER_FAILED_LABEL) {
      return false;
    }

    ctx.save();
    if (this.noise.naturalWidth) {
      const offset = this.motion && index === this.index ? Math.floor(performance.now() / 100) % 30 : 0;
      ctx.globalAlpha *= 0.65;
      ctx.drawImage(this.noise, offset, (offset * 7) % 20, 320, 180, 0, y, w, h);
    }

    ctx.globalAlpha = 1;
    ctx.fillStyle = "#121217";
    ctx.fillRect(w / 2 - 162, y + h / 2 - 32, 324, 64);
    ctx.fillStyle = "#fff";
    ctx.font = '600 32px "IBM Plex Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(CHECKER_FAILED_LABEL, w / 2, y + h / 2, 294);
    ctx.restore();
    return true;
  }
}
