export const PAGE_SIZE = 50;
export const errorCodes = [
  "alreadyConnected","invalid","removal","recipient","format","smtpLogin","submission","file","size",
  "destination","write","readonly","unsupportedMove","login","network","local","keychain",
  "provider","microsoft","clientId","inbox","folders","busy","offline","expired","search"
] as const;
export type MailError = typeof errorCodes[number];
export type Failure = {error:MailError; outcome?:"unknown"|"rejected"};
export type Result<T = object> = (T & {error?:never}) | Failure;
export type Filter = ""|"unread"|"flagged";
export interface Folder { name:string; sep?:string; attrs?:string[]|null; unseen?:number; total?:number; flagged?:number }
export interface AccountInfo {
  address:string; folders:Folder[]; updated?:number|undefined; error?:MailError|undefined;
  idle?:boolean|undefined; busy?:boolean|undefined; removing?:boolean|undefined;
}
export interface Source { account:string; folder:string; uid:number; validity:number }
export interface Header {
  uid:number; subject:string; sender:string; address:string; date:number;
  unread:boolean; flagged:boolean; preview:string;
}
export interface Message extends Header, Source {}
export interface Cursor { address:string; folder:string; before?:number|undefined; validity?:number|undefined }
export interface Query extends Cursor { query:string; filter:Filter }
export interface PageRequest extends Query { local:boolean }
export interface VerifiedRange extends Cursor { validity:number; next:number; uids:number[] }
export interface Page { verified?:VerifiedRange; messages:Message[]; next:number; validity?:number|undefined; cacheError?:boolean; idle?:boolean }
export interface Attachment { name:string; kind:string; size:number }
// Detect old, unparsed cache entries only. HTML rendering requires the Go sanitizer.
export const rawDocument = /^\s*<(?:!doctype\s+html|html)(?:\s|>)/i;

export interface Body {
  text:string; html?:string; linksLimited?:boolean; truncated?:boolean; remote?:boolean; attachments?:Attachment[];
  replyTo?:string; messageID?:string; links?:string[]|null; legacy?:number;
}
export type Change = {source:Source} & (
  | {unread:boolean; destination?:never; createArchive?:never}
  | {destination:string; createArchive?:boolean; unread?:never}
);
export type Outcome = "confirmed"|"rejected"|"unknown";
export interface ChangeResult {
  outcome:Outcome; needsRefresh:boolean; cacheError?:boolean; error?:MailError|undefined;
}
export interface Draft {draft:string}
export interface DraftFile {id:string; name:string}
export interface Letter {address:string; to:string; subject:string; body:string; replyID:string}
export interface SavedDraft extends Draft, Letter {
  uncertain?:boolean;
  forwardSource:Source|null; includeOriginal:boolean; attachments:string[];
}
export type DraftTitle = Pick<SavedDraft,"draft"|"address"|"subject"|"to"|"uncertain"> & {updated:number};
export interface Submission extends Draft, Letter {retry?:boolean; fileIDs:string[]; forward:Source|null}
export interface Credentials {address:string; password:string; replace?:boolean}
export interface Update {accounts:AccountInfo[]; changed?:string|undefined; initial?:boolean}
export interface McpInfo {enabled:boolean; helper:string|null; trusted?:string[]}
export type McpDecision="session"|"always"|"deny";
export interface McpPrompt {
  client:string; action:string; detail:string; remember:boolean; language:Language;
}
export interface Events {mcpInfo:McpInfo;accountSetup:boolean;preferences:Preferences;resetWidths:boolean;accounts:Update; showInbox:string; link:number}
type Rpc<I,O> = {input:I; output:O};
export interface Appearance {
  theme:"system"|"light"|"dark";
  sidebar?:number;
  list?:number;
}
export type Language="ru"|"en";
export interface Preferences {
  language?:Language;
  theme:Appearance["theme"];
  autoRead:boolean;
  notifications:boolean;
}
export type PermissionStatus = "granted"|"denied"|"undetermined"|"unsupported";
export interface Methods {
  preferences:Rpc<void,Preferences>;
  savePreferences:Rpc<Preferences,boolean>;
  resetWidths:Rpc<void,boolean>;
  openSettings:Rpc<void,void>;
  mcpInfo:Rpc<void,McpInfo>;
  takeSetup:Rpc<void,string|null>;
  appearance:Rpc<void,Appearance>;
  saveAppearance:Rpc<Appearance,boolean>;
  status:Rpc<void,AccountInfo[]>;
  page:Rpc<PageRequest,Result<Page>>;
  read:Rpc<Source,Result<Body>>;
  refresh:Rpc<void,void>;
  startMicrosoft:Rpc<{address:string;clientId:string;replace?:boolean},Result<{id:string;code:string}>>;
  finishMicrosoft:Rpc<{id:string},Result<{pending?:boolean;syncError?:MailError|undefined}>>;
  connect:Rpc<Credentials,Result<{syncError?:MailError|undefined}>>;
  disconnect:Rpc<{address:string},Result>;
  change:Rpc<Change,ChangeResult>;
  markFolderRead:Rpc<{address:string;folder:string},Result<{validity:number;through:number;cacheError:boolean}>|null>;
  changeMany:Rpc<Change[],ChangeResult[]>;
  link:Rpc<{url:string},boolean>;
  attachment:Rpc<{source:Source;index:number;preview:boolean},Result<{cancelled?:boolean}>>;
  beginDraft:Rpc<void,string>;
  saveDraft:Rpc<SavedDraft,void>;
  countDrafts:Rpc<void,number>;
  listDrafts:Rpc<void,DraftTitle[]>;
  resumeDraft:Rpc<Draft,SavedDraft>;
  discardDraft:Rpc<Draft,void>;
  endDraft:Rpc<Draft,void>;
  pickFiles:Rpc<Draft,DraftFile[]>;
  clearFiles:Rpc<Draft,DraftFile[]>;
  submit:Rpc<Submission,Result<{cleanupFailed?:boolean}>>;
  notifications:Rpc<{enable:boolean},PermissionStatus>;
}
export type Handlers = {[K in keyof Methods]: (input:Methods[K]["input"]) =>
  Methods[K]["output"] | Promise<Methods[K]["output"]>};

export type Api<K extends keyof Methods> = {
  [P in K]:(input:Methods[P]["input"])=>Promise<Methods[P]["output"]>
};
