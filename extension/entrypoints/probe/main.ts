/**
 * Loaded in a hidden frame by the user scripts guide. A fresh extension page sees whether user scripts are allowed now:
 * a context that started while they were off (the background's, for one) keeps seeing them as off until it reloads.
 */
import { userScriptsState } from "../../lib/capture";

void userScriptsState().then((state) => parent.postMessage({ bookmarkioUserScripts: state }, location.origin));
