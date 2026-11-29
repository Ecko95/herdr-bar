/** BUSY Bar address the app talks to, set at build time with `busy-cli build --addr`; `localhost` by default. */
declare const __BUSY_ADDR__: string;

/** A device input event. */
type BusyInputEvent =
  | {
      readonly key: "encoder";
      readonly action: "clockwise" | "counterclockwise";
      readonly delta: 1 | -1;
    }
  | {
      readonly key: "ok" | "start" | "back";
      readonly action: "press" | "release" | "short" | "long" | "repeat";
    };

/** Detaches the handler. The runtime may stop the app once nothing else keeps it alive. */
type BusyUnbind = () => void;

/** Subscribes to device input. Only 'input' is accepted. */
declare function listen(type: "input", handler: (event: BusyInputEvent) => void): BusyUnbind;
