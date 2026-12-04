import { Component, createRef, type ReactNode } from "react";
import { SCOREBOARD_UPDATE_DURATION_MS } from "@/shared/config/scoreboardMotion";
import { isMotionAllowed, watchMotionDisable } from "@/shared/lib/motionPreference";

interface Props {
  teams: readonly {
    id: string;
  }[] | null;
  generation: number;
  children: ReactNode;
}

interface Snapshot {
  positions: Map<string, DOMRect>;
  focusedTeam: string | undefined;
}

const cardSelector = ".team-card[data-team-id]";
const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

export class TeamRankMotion extends Component<Props, object, Snapshot | null> {
  private readonly root = createRef<HTMLDivElement>();
  private stopAnimations?: () => void;

  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const root = this.root.current;
    const { teams, generation } = this.props;
    if (
      !root || !teams || !previous.teams || previous.generation !== generation ||
      teams === previous.teams ||
      (teams.length === previous.teams.length &&
        teams.every(({ id }, index) => id === previous.teams?.[index].id))
    ) {
      return null;
    }

    const positions = new Map<string, DOMRect>();
    let focusedTeam: string | undefined;
    const motionAllowed = document.documentElement.dataset.motion !== "off" &&
      isMotionAllowed(window.matchMedia(reducedMotionQuery));
    for (const card of root.querySelectorAll<HTMLAnchorElement>(cardSelector)) {
      const id = card.dataset.teamId!;
      if (motionAllowed) {
        positions.set(id, card.getBoundingClientRect());
      }

      if (card === document.activeElement) {
        focusedTeam = id;
      }
    }

    return {
      positions,
      focusedTeam,
    };
  }

  componentDidUpdate(previous: Props, _state: object, snapshot: Snapshot | null) {
    if (!snapshot && previous.generation === this.props.generation) {
      return;
    }

    this.stopAnimations?.();
    const root = this.root.current;
    if (!root || !snapshot) {
      return;
    }

    const animations: Animation[] = [];
    for (const card of root.querySelectorAll<HTMLAnchorElement>(cardSelector)) {
      const id = card.dataset.teamId!;
      if (id === snapshot.focusedTeam && document.activeElement === document.body) {
        card.focus({
          preventScroll: true
        });
      }

      const before = snapshot.positions.get(id);
      if (!before || typeof card.animate !== "function") {
        continue;
      }

      const after = card.getBoundingClientRect();
      const x = before.left + before.width / 2 - (after.left + after.width / 2);
      const y = before.top + before.height / 2 - (after.top + after.height / 2);
      if (Math.abs(x) < 1 && Math.abs(y) < 1) {
        continue;
      }

      const scale = before.width > 0 && before.height > 0 && after.width > 0 && after.height > 0
        ? `${before.width / after.width} ${before.height / after.height}`
        : "1";
      const zIndex = y > 0 ? 3 : 2;
      const animation = card.animate([{
        translate: `${x}px ${y}px`,
        scale,
        zIndex,
      }, {
        translate: "0px 0px",
        scale: "1",
        zIndex,
      }], {
        duration: SCOREBOARD_UPDATE_DURATION_MS,
        easing: "cubic-bezier(.22,1,.36,1)",
        fill: "backwards",
      });
      animation.id = "team-rank-move";
      animations.push(animation);
    }

    if (animations.length === 0) {
      return;
    }

    const stop = () => {
      for (const animation of animations) {
        animation.cancel();
      }

      release();
    };
    const unwatch = watchMotionDisable(window.matchMedia(reducedMotionQuery), stop);
    const release = () => {
      unwatch();
      if (this.stopAnimations === stop) {
        this.stopAnimations = undefined;
      }
    };
    this.stopAnimations = stop;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(release);
  }

  componentWillUnmount() {
    this.stopAnimations?.();
  }

  render() {
    return <div ref={this.root} className="teams-page">{this.props.children}</div>;
  }
}
