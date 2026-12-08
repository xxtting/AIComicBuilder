/**
 * Canvas ratio → image provider options.
 *
 * Shared by the HTTP routes and the background task handlers so a batch run
 * produces exactly the same frame geometry as a single-shot run.
 */
export function ratioToImageOpts(ratio?: string): { aspectRatio?: string; size?: string } {
  switch (ratio) {
    case "16:9": return { aspectRatio: "16:9", size: "2560x1440" };
    case "9:16": return { aspectRatio: "9:16", size: "1440x2560" };
    case "1:1":   return { aspectRatio: "1:1",  size: "2048x2048" };
    default:      return { aspectRatio: "16:9", size: "2560x1440" };
  }
}
