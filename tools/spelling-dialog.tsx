// Shows the spelling consent dialog without an account, in the app's theme,
// for pictures at phone sizes. Prints "SHOT spelling" once it has settled.
import { print } from "ziran";
import { profileTheme } from "waozi/entity/profile";
import "ziran/mui/palette.css";
import "ziran/mui/foundation.css";
import "ziran/mui/typography.css";
import "ziran/mui/controls.css";
import "ziran/mui/surfaces.css";
import "ziran/mui/layout.css";
import "ziran/mui/platform.css";
import { SpellingPanel } from "../spelling-dialog";
import { spellingDialog } from "../spelling";

const theme = profileTheme();
spellingDialog.value = true;
let started = -1;

export default (
  <window title="Diary spelling" w={400} h={760}>
    <main
      className={theme.className() + " diary"}
      style={theme.style() + "padding:16px"}
      onFrame={(time) => {
        const changed = theme.frame(time);
        if (started < 0) {
          started = time;
        }
        if (started >= 0 && time - started > 1500) {
          print("SHOT spelling");
          started = Infinity;
          return changed;
        }
        return true;
      }}
    >
      <p>Diary</p>
      <SpellingPanel locale={0} />
    </main>
  </window>
);
