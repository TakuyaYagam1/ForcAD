import { Component, createRef, type ReactNode } from "react";
import { SCOREBOARD_UPDATE_DURATION_MS } from "@/shared/config/scoreboardMotion";
import { isMotionAllowed, watchMotionDisable } from "@/shared/lib/motionPreference";

interface Props {
  teams: readonly {
    id: string
  }[];
  motionEpoch: number;
  children: ReactNode;
}

type RowPositions = Map<string, number>;

export class ScoreboardRows extends Component<Props, object, RowPositions | null> {
  private readonly body = createRef<HTMLTableSectionElement>();
  private stopAnimations?: () => void;

  // Read the displayed positions before React moves the keyed rows, including
  // the current offset if a new ranking arrives during a previous animation.
  getSnapshotBeforeUpdate(previous: Props): RowPositions | null {
    const { teams, motionEpoch } = this.props;
    const body = this.body.current;
    if (
      !body || previous.motionEpoch !== motionEpoch || previous.teams === teams ||
      (previous.teams.length === teams.length && teams.every(({ id }, index) => {
        return id === previous.teams[index].id
      })) || document.documentElement.dataset.motion === "off" ||
      !isMotionAllowed(window.matchMedia("(prefers-reduced-motion: reduce)"))
    ) {
      return null;
    }

    const positions: RowPositions = new Map();
    const top = body.getBoundingClientRect().top;
    for (const row of body.rows) {
      if (row.dataset.teamId) {
        positions.set(row.dataset.teamId, row.getBoundingClientRect().top - top);
      }
    }
    return positions;
  }

  componentDidUpdate(previous: Props, _state: object, positions: RowPositions | null) {
    if (!positions && previous.motionEpoch === this.props.motionEpoch) {
      return;
    }

    this.stopAnimations?.();
    const body = this.body.current;
    if (!positions || !body) {
      return;
    }

    const top = body.getBoundingClientRect().top;
    const moves: [HTMLTableRowElement, number][] = [];
    for (const row of body.rows) {
      const oldTop = positions.get(row.dataset.teamId ?? "");
      if (oldTop === undefined) {
        continue;
      }

      const delta = oldTop - (row.getBoundingClientRect().top - top);
      if (Math.abs(delta) >= 1) {
        moves.push([row, delta]);
      }
    }
    if (moves.length === 0) {
      return;
    }

    const animations = moves.map(([row, delta]) => {
      return row.animate([{
        transform: `translateY(${delta}px)`
      }, {
        transform: "translateY(0)"
      }], {
        duration: SCOREBOARD_UPDATE_DURATION_MS,
        easing: "cubic-bezier(.22,1,.36,1)",
        fill: "backwards",
      })
    });
    const stop = () => {
      for (const animation of animations) {
        animation.cancel();
      }
      release();
    };
    const unwatch = watchMotionDisable(window.matchMedia("(prefers-reduced-motion: reduce)"), stop);
    const release = () => {
      unwatch();
      if (this.stopAnimations === stop) {
        this.stopAnimations = undefined;
      }
    };
    this.stopAnimations = stop;
    void Promise.allSettled(animations.map((animation) => {
      return animation.finished
    })).then(release);
  }

  componentWillUnmount() {
    this.stopAnimations?.();
  }

  render() {
    return <tbody ref={this.body}>{this.props.children}</tbody>;
  }
}
