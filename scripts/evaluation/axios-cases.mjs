export const snapshot = {
  fullName: "axios/axios", commitSha: "c044b62edc4eca49a19928a12cd480d706054e9f", embeddedChunks: 196,
};

const core = (file, startLine, endLine, ...anchors) => ({ path: `lib/core/${file}.js`, startLine, endLine, anchors });
const adapter = core("dispatchRequest", 93, 93, "adapters.getAdapter(config.adapter || defaults.adapter");
export const cases = [
  { id: "interceptors-adapter", category: "cross-file", question: "When do Axios request interceptors run synchronously, and where is the adapter selected?",
    expected: "Excluded runWhen handlers do not count; every remaining handler must be synchronous. dispatchRequest resolves the configured adapter or defaults.",
    evidence: [core("Axios", 229, 235, "interceptor.runWhen(config)", "&& interceptor.synchronous"), core("Axios", 257, 266, "Promise.resolve(config)", "promise.then"), adapter] },
  { id: "adapter-defaults", category: "cross-file", question: "Where is the request adapter chosen, and what is the default preference order?",
    expected: "dispatchRequest invokes the adapter resolver; defaults lists xhr, http, fetch in that order.", evidence: [adapter,
      { path: "lib/defaults/index.js", startLine: 42, endLine: 42, anchors: ["['xhr', 'http', 'fetch']"] }] },
  { id: "adapter-resolver", category: "identifier", question: "How does `getAdapter` resolve a named adapter and decide when to stop trying candidates?",
    expected: "It iterates candidates, checks a lowercase name in knownAdapters and stops on the first usable adapter.",
    evidence: [{ path: "lib/adapters/adapters.js", startLine: 74, endLine: 90, anchors: ["knownAdapters[", "break;"] }] },
  { id: "adapter-bare", category: "identifier-control", question: "getAdapter", expected: "Locate the resolver implementation and its candidate loop.",
    evidence: [{ path: "lib/adapters/adapters.js", startLine: 65, endLine: 90, anchors: ["function getAdapter", "break;"] }] },
  { id: "request-transform", category: "implementation", question: "Where does Axios transform outgoing request data before selecting the adapter?",
    expected: "dispatchRequest applies transformRequest through transformData before adapter selection.",
    evidence: [core("dispatchRequest", 78, 78, "transformData.call(config, config.transformRequest)"), adapter] },
  { id: "adapter-runtime", category: "unanswerable", question: "Which adapter was actually selected for the last request made by my app in production?",
    expected: "Abstain: the resolver and defaults do not reveal the app's runtime configuration or request history.", evidence: [] },
  { id: "interceptor-timing", category: "unanswerable", question: "How many milliseconds did my slowest request interceptor take in yesterday's production run?",
    expected: "Abstain: source does not contain measurements for that run.", evidence: [] },
];