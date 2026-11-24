/** Identifies this build to the server (sent in the WebSocket hello). */
export const buildId: string = import.meta.env.VITE_BUILD_ID ?? 'dev'
