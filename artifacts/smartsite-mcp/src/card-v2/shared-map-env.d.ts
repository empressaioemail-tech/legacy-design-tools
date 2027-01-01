/** The shared-map build's virtual module: MapLibre's CSP worker bundle as a function of its global scope. */
declare module "ss:maplibre-worker" {
  const start: (self: unknown, workerGlobalScope: abstract new (...args: never[]) => unknown) => void;
  export default start;
}
