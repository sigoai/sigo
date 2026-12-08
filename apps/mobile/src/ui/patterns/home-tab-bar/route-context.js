// Metro statically collects home routes; routes only handle tab switching while account, terminal, and QR deep links stay in the app shell.
export const homeTabRoutes = require.context("./routes", false, /\.tsx?$/);
