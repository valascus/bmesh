import { createRoot } from "react-dom/client";
import { BasicExample } from "./basic";

const container = document.getElementById("app");
if (!container) throw new Error("#app not found");
createRoot(container).render(<BasicExample />);
