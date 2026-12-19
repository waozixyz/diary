/* Linked only into the private-display test. Send the same text and UTF-16
 * selection events as the Android host to the focused production editor. */
#include "zx/ui/internal.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

void __real_zx_ui_key(unsigned long key, const char *text);

static void publish(const char *text, int caret) {
  zx_ui_text_selection(zx_utf8(zx_ui.runtime, text), caret, caret);
}

void __wrap_zx_ui_key(unsigned long key, const char *text) {
  if (strcmp(zx_ui_focused_input(), "diary-entry-text") ||
      (key != 'q' && key != 'w' && key != 'v')) {
    __real_zx_ui_key(key, text);
    return;
  }
  if (key == 'v') {
    assert(!strcmp(zx_ui.editor.value, "Apple"));
    assert(ui_node_find(zx_ui.bundle, "diary-entry-text-block-1") >= 0);
    assert(ui_node_find(zx_ui.bundle, "diary-entry-text-block-2") < 0);
    puts("reopened two lines");
    fflush(stdout);
    return;
  }
  char draft[129];
  memset(draft, 'a', 128);
  draft[128] = 0;
  publish(draft, 128);
  unsigned long before = zx_ui_update_count();
  struct timespec start, end;
  clock_gettime(CLOCK_MONOTONIC, &start);
  for (int i = 127; i >= 8; i--) {
    assert(!zx_ui_key_event(0xff08, ""));
    draft[i] = 0;
    publish(draft, i);
    assert(!strcmp(zx_ui.editor.value, draft));
    assert(zx_ui.editor.cursor == (size_t)i);
  }
  clock_gettime(CLOCK_MONOTONIC, &end);
  double ms = (end.tv_sec - start.tv_sec) * 1000.0 + (end.tv_nsec - start.tv_nsec) / 1e6;
  printf("120 Backspaces %.3f ms, %lu full updates\n", ms, zx_ui_update_count() - before);
  fflush(stdout);
  publish("AppleXYZPear", 8);
  zx_ui_selection(5, 8);
  if (key == 'q') {
    publish("Apple\nPear", 6);
  } else {
    publish("Apple\r\nPear", 7);
  }
  assert(!strcmp(zx_ui_focused_input(), "diary-entry-text-block-1"));
  assert(!strcmp(zx_ui.editor.value, "Pear"));
  assert(zx_ui.editor.cursor == 0);
}
