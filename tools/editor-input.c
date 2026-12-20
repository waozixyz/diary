/* Linked only into the private-display test. Send the same text and UTF-16
 * selection events as the Android host to the focused production editor. */
#include "zx/ui/internal.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include "paragraph-returns.h"

void __real_zx_ui_key(unsigned long key, const char *text);

static void publish(const char *text, int caret) {
  zx_ui_text_selection(zx_utf8(zx_ui.runtime, text), caret, caret);
}

void __wrap_zx_ui_key(unsigned long key, const char *text) {
  // Only the returns case sets DIARY_RETURNS_OUT; other cases type these
  // letters. Its steps run from any journal paragraph; see paragraph-returns.h.
  if (getenv("DIARY_RETURNS_OUT") && !strncmp(zx_ui_focused_input(), "diary-entry-text", 16) &&
      returns_step((int)key, __real_zx_ui_key)) {
    return;
  }
  if (key == 'b' && !strcmp(zx_ui_focused_input(), "diary-entry-text")) {
    // Android publishes the whole active paragraph, then forwards Backspace
    // at offset zero to the shared editor. Exercise the actual focus handoff.
    publish("Apple\n\n\nPear", 12);
    zx_ui_selection(0, 0);
    zx_ui_update();
    assert(!strcmp(zx_ui_focused_input(), "diary-entry-text-block-3"));
    assert(!strcmp(zx_ui.editor.value, "Pear") && zx_ui.editor.cursor == 0);
    for (int i = 2; i >= 0; i--) {
      assert(zx_ui_key_event(0xff08, ""));
      if (i) {
        assert(!strcmp(zx_ui_focused_input(), i == 2 ? "diary-entry-text-block-2"
                                                     : "diary-entry-text-block-1"));
        assert(!strcmp(zx_ui.editor.value, "Pear") && zx_ui.editor.cursor == 0);
      }
    }
    assert(!strcmp(zx_ui_focused_input(), "diary-entry-text"));
    assert(!strcmp(zx_ui.editor.value, "ApplePear") && zx_ui.editor.cursor == 5);
    publish("Apple\r\n", 7);
    assert(!strcmp(zx_ui_focused_input(), "diary-entry-text-block-1"));
    assert(zx_ui_key_event(0xff08, ""));
    assert(!strcmp(zx_ui.editor.value, "Apple") && zx_ui.editor.cursor == 5);
    publish("Apple\nPear", 6);
    puts("removed three separators and a trailing CRLF");
    fflush(stdout);
    return;
  }
  if (key == 'x' && !strcmp(zx_ui_focused_input(), "diary-entry-text")) {
    char paste[24000] = "", paragraph[4096] = "";
    for (int i = 0; i < 120; i++)
      strcat(paste, "A journal line with some words and spaces to wrap across the narrow screen.\n");
    for (int i = 0; i < 60; i++)
      strcat(paragraph, "A longer pasted paragraph with text to delete. ");
    strcat(paste, paragraph);
    publish(paste, (int)strlen(paste));
    zx_ui_update();
    assert(!strcmp(zx_ui.editor.value, paragraph));
    unsigned long before = zx_ui_update_count();
    double keys = 0, input = 0, frames = 0, worst = 0;
    int length = (int)strlen(paragraph);
    for (int i = 0; i < 120; i++) {
      double start = zx_frame_clock();
      assert(!zx_ui_key_event(0xff08, ""));
      double sent = zx_frame_clock();
      paragraph[--length] = 0;
      publish(paragraph, length);
      double applied = zx_frame_clock();
      zx_ui_frame(applied);
      double end = zx_frame_clock();
      keys += sent - start;
      input += applied - sent;
      frames += end - applied;
      if (end - start > worst) worst = end - start;
      assert(!strcmp(zx_ui.editor.value, paragraph));
      assert(zx_ui.editor.cursor == (size_t)length);
    }
    assert(zx_ui_update_count() - before < 10);
    printf("Pasted 120 Backspaces keys %.2f input %.2f frames %.2f worst %.2f ms, %lu full updates\n",
           keys, input, frames, worst, zx_ui_update_count() - before);
    fflush(stdout);
    return;
  }
  if (key == 'm' && !strcmp(zx_ui_focused_input(), "diary-entry-text")) {
    const char *paste = "**A formatted paragraph**\nNext line";
    publish(paste, (int)strlen(paste));
    zx_ui_update();
    int second = ui_node_find(zx_ui.bundle, "diary-entry-text-block-1");
    assert(second >= 0);
    int y = zx_ui.bundle->node[second].y;
    int first = ui_node_find(zx_ui.bundle, "diary-entry-text");
    assert(first >= 0);
    Node *field = &zx_ui.bundle->node[first];
    zx_ui_pointer_tap(field->x + 32, field->y + 12);
    zx_ui_update();
    assert(!strcmp(zx_ui.editor.value, "A formatted paragraph"));
    zx_ui_selection(9, 9);
    zx_ui_update();
    second = ui_node_find(zx_ui.bundle, "diary-entry-text-block-1");
    assert(second >= 0 && zx_ui.bundle->node[second].y == y);
    puts("styled selection stable");
    fflush(stdout);
    return;
  }
  if (key == 'k' && !strcmp(zx_ui_focused_input(), "diary-entry-text")) {
    // A narrow 54-character word fits on one line here. Counting letters
    // instead of measuring the rendered run used to allocate two rows.
    char line[64];
    memset(line, 'i', 54);
    line[54] = 0;
    publish(line, 54);
    int start = zx_ui_input_node()->y;
    strcat(line, " ");
    publish(line, 55);
    zx_ui_update();
    assert(zx_ui.editor.cursor == 55 && !strcmp(zx_ui.editor.value, line));
    assert(zx_ui_input_node()->y == start);
    strcat(line, "\n");
    publish(line, 56);
    Node *next = zx_ui_input_node();
    printf("Space matched, Enter advanced %d px, line height %d\n", next->y - start,
           zx_ui.bundle->scene.editor.line_height);
    fflush(stdout);
    assert(next->y - start == zx_ui.bundle->scene.editor.line_height);
    assert(zx_ui.editor.cursor == 0 && !*zx_ui.editor.value);
    return;
  }
  if (key == 'j' && !strcmp(zx_ui_focused_input(), "diary-entry-text")) {
    char paste[4096] = "";
    for (int i = 0; i < 40; i++)
      strcat(paste, "A long pasted line in the journal. ");
    size_t mid = strlen(paste) / 2 + 5;
    publish(paste, (int)strlen(paste));
    zx_ui_selection(mid, mid);
    zx_ui_update();
    memmove(paste + mid + 1, paste + mid, strlen(paste + mid) + 1);
    paste[mid] = '\n';
    publish(paste, mid + 1);
    assert(!strcmp(zx_ui.editor.value, paste + mid + 1));
    int first_y = zx_ui_input_node()->y;
    for (int i = 0; i < 3; i++) {
      Node *field = zx_ui_input_node();
      printf("split %d %s y=%d h=%d clip=%d,%d caret=%zu\n", i,
             zx_ui_focused_input(), field->y, field->h, field->clip.y,
             field->clip.h, zx_ui.editor.cursor);
      fflush(stdout);
      assert(zx_ui.editor.cursor == 0);
      assert(field->h > field->clip.h && field->y == first_y);
      assert(field->y >= field->clip.y &&
             field->y + 26 <= field->clip.y + field->clip.h);
      zx_ui.reveal_focus = 1;
      zx_ui_update();
    }
    // Enter again at the start of the remaining wrapped paragraph.
    publish(paste + mid, 1);
    assert(!strcmp(zx_ui_focused_input(), "diary-entry-text-block-2"));
    assert(!strcmp(zx_ui.editor.value, paste + mid + 1));
    Node *next = zx_ui_input_node();
    assert(zx_ui.editor.cursor == 0 && next->y >= next->clip.y &&
           next->y + 26 <= next->clip.y + next->clip.h);
    puts("second split visible");
    fflush(stdout);
    return;
  }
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
