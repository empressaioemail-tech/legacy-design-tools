declare module "*.css" {
  const css: string;
  export default css;
}
declare module "*.woff2" {
  const base64: string;
  export default base64;
}
declare module "pdfjs-dist/legacy/build/pdf.min.mjs" {
  export * from "pdfjs-dist";
}
declare module "pdfjs-dist/legacy/build/pdf.worker.min.mjs" {
  export const WorkerMessageHandler: unknown;
}
