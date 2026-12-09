import { loadEnvFile } from "node:process";
import { createApp } from "./app.js";
try {
  loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
createApp().listen(Number(process.env.PORT) || 3001, "0.0.0.0", () =>
  console.log("Writer server listening"),
);
