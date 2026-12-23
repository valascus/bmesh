import { devices } from "@playwright/test";
import base from "./playwright.config";
export default {
  ...base,
  workers: 2,
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
};
