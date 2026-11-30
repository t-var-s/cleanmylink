// Workers entry. The only file that may use Workers-only APIs; the core under
// src/ uses Web standard APIs and Hono.

import { createApp } from "./app";

export default createApp();
