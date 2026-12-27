const paths = {
  terminal: "m5 6 6 6-6 6m8 0h6",
  repo: "M5 18V5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12M9 7h6",
  side: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM9 4v16",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  logout: "M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5",
  commit: "M2 12h5m10 0h5m-5 0a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
  up: "M12 20V4m-7 7 7-7 7 7",
  enter: "M20 5v10H4m5-5-5 5 5 5",
  external: "M8 16 20 4m-9 0h9v9M6 5H4v15h15v-2",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  layers: "m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5",
  branch: "M6 15V3m0 12a3 3 0 1 0 .01 0M18 9a3 3 0 1 0-.01 0M6 15c0-5 12 0 12-6",
  chat: "M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 3V6q0-2 2-2Z",
  search: "M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 0 0 15 0ZM16 16l5 5",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  check: "m4 12 5 5 11-11",
  alert: "M12 7v6m0 4v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Mark() {
  return (
    <span className="mark">
      <Icon name="terminal" />
    </span>
  );
}
export function Brand() {
  return (
    <span className="brand">
      <Mark />
      RepoPilot
    </span>
  );
}
export function Commit({ sha }: { sha: string }) {
  return (
    <span className="commit" title={sha}>
      <Icon name="commit" />
      {sha.slice(0, 8)}
    </span>
  );
}
export function Stack() {
  return (
    <div className="art" aria-hidden="true">
      <svg viewBox="0 0 180 96" width="180" height="96" fill="none" stroke="currentColor" strokeLinejoin="round">
        <path opacity=".35" strokeDasharray="3 4" d="M6 30l116 58m52-58L58 88M6 66l116-58m52 58L58 8" />
        {[32, 16, 0].map((y) => (
          <g key={y} transform={`translate(0 ${y})`}>
            <path fill="#12362e" d="m52 30 38 19 38-19v6L90 55 52 36Z" />
            <path fill={y ? "#193f36" : "#97f6d3"} d="M52 30 90 11l38 19-38 19Z" />
          </g>
        ))}
        <path stroke="#103b30" strokeWidth="2.5" d="m80 24 2 7-12 1m16 2 10 5" transform="translate(6 -2)" />
      </svg>
    </div>
  );
}
