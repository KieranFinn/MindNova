declare module 'virtual:mindnova-file-*' {
  const runtime: { js: string; css: string; jsHash: string; cssHash: string };
  export default runtime;
}
declare module 'virtual:mindnova-page-parser' {
  const url: string;
  export default url;
}
