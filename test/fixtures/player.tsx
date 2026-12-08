import { createRoot } from "react-dom/client";
import { Players } from "../../ui/player";

const moments = [{ start: 4, end: 5 }, { start: 1, end: 2 }];
createRoot(document.getElementById("root")!).render(<Players body={document.querySelector("main")} moments={moments} />);
