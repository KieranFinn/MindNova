/** 仅在三维单图导出打包时置为真。应用和多图跟学保留全部图形类型。 */
interface ImportMeta { readonly mindnovaSceneOnly?: boolean }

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
