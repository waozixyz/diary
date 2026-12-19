#!/bin/sh
# Link the test driver only into the final native UI executable.
case " $* " in
  *' -DZIRAN_APP_UI '*) set -- "$@" "$(dirname "$0")/editor-input.c" -Wl,--wrap=zx_ui_key ;;
esac
exec cc "$@"
