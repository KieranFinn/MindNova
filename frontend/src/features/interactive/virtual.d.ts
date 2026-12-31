declare module 'virtual:mindnova-file-*' {
  const runtime: import('./offlineDocument.ts').Runtime;
  export default runtime;
}
declare module '*?worker&inline' {
  const Factory: new () => Worker;
  export default Factory;
}
declare module 'virtual:mindnova-page-parser' {
  const url: string;
  export default url;
}

declare module 'virtual:mindnova-studio' {
  const library: string;
  export default library;
}
