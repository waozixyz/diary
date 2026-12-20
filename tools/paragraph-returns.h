/* Insert-then-Backspace scenario for the production journal editor. Shared by
 * the standalone Diary driver (tools/editor-input.c) and the embedded Breeze
 * driver (waozi/breeze tests/diary-ime.c), so both hosts run the same steps.
 *
 * A synthetic long entry is pasted, then fresh paragraph breaks are added in
 * the middle of a wrapped paragraph, a few words before the end and at the
 * very end. Each just-created break is removed with Backspace. After every
 * step the focused block, its text and caret, the whole document and the
 * visible caret line are checked against an independent paragraph model.
 *
 * Keys arrive through the desktop key entry (X11 sends "\r" and "\b"). The
 * input-method round sends what the Android host sends: the active paragraph
 * as a composition grows, a committed newline as replacement text or as an
 * Enter key, and Backspace at offset zero forwarded as a key. */
#ifndef DIARY_PARAGRAPH_RETURNS_H
#define DIARY_PARAGRAPH_RETURNS_H

#include "zx/ui/internal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define RETURNS_LINES 47
#define RETURNS_BLOCKS (RETURNS_LINES + 16)
#define RETURNS_BREAKS 3

typedef void (*ReturnsKey)(unsigned long key, const char *text);
static void returns_save(const char *name, const char *text);

static struct {
  char *block[RETURNS_BLOCKS];
  int count;
  int checks;
  /* Android host scrolls needed after placing the caret, and after edits. */
  int placement_reveals, edit_reveals;
  /* Longest pause between two edits at one target. Diary saves after two
   * seconds without edits, so only pauses below that keep a burst unsaved. */
  double last_edit, max_gap;
} returns_model;

#define returns_fail(...)                                                     \
  do {                                                                        \
    fprintf(stderr, "paragraph returns: " __VA_ARGS__);                       \
    fputc('\n', stderr);                                                      \
    abort();                                                                  \
  } while (0)

static char *returns_copy(const char *text, size_t length) {
  char *copy = malloc(length + 1);
  if (!copy) {
    returns_fail("out of memory");
  }
  memcpy(copy, text, length);
  copy[length] = 0;
  return copy;
}

static void returns_id(int index, char *id, size_t size) {
  if (index == 0) {
    snprintf(id, size, "diary-entry-text");
  } else {
    snprintf(id, size, "diary-entry-text-block-%d", index);
  }
}

static char *returns_document(void) {
  size_t length = 0;
  for (int i = 0; i < returns_model.count; i++) {
    length += strlen(returns_model.block[i]) + 1;
  }
  char *text = malloc(length + 1), *at = text;
  if (!text) {
    returns_fail("out of memory");
  }
  for (int i = 0; i < returns_model.count; i++) {
    size_t n = strlen(returns_model.block[i]);
    memcpy(at, returns_model.block[i], n);
    at += n;
    if (i + 1 < returns_model.count) {
      *at++ = '\n';
    }
  }
  *at = 0;
  return text;
}

static void returns_publish(const char *text, int caret) {
  zx_ui_text_selection(zx_utf8(zx_ui.runtime, text), caret, caret);
}

/* Let the host present one frame, as it does between input events. */
static void returns_frame(void) {
  zx_ui_update();
  zx_ui_frame(zx_frame_clock());
}

/* The caret's line must lie inside the editor's clip and the window. */
static int returns_visible(const char *step) {
  Node *field = zx_ui_input_node();
  if (!field) {
    returns_fail("%s: no focused field", step);
  }
  AppClip line = {field->x, field->y, field->w, field->h};
  zx_ui_input_reveal_line(field, &line);
  int top = zx_ui.scroll_y, bottom = zx_ui.scroll_y + zx_ui.bundle->scene.h;
  if (field->clipped) {
    top = field->clip.y > top ? field->clip.y : top;
    int end = field->clip.y + field->clip.h;
    bottom = end < bottom ? end : bottom;
  }
  if (line.h <= 0 || line.y < top || line.y + line.h > bottom) {
    returns_fail("%s: caret line [%d, %d) outside visible [%d, %d), field y %d h %d",
                 step, line.y, line.y + line.h, top, bottom, field->y, field->h);
  }
  return line.y - top;
}

/* What the Android host does after any text or selection change
 * (ZxActivity.onPreDraw): scroll a content-sized field through its ZX parent
 * until the caret line shows. Desktop keys get no such help. */
static void returns_host_reveal(int *count) {
  Node *field = zx_ui_input_node();
  if (!field || !field->clipped) {
    return;
  }
  AppClip line = {field->x, field->y, field->w, field->h};
  zx_ui_input_reveal_line(field, &line);
  int top = field->clip.y, bottom = field->clip.y + field->clip.h;
  int delta = line.y < top ? line.y - top
              : line.y + line.h > bottom ? line.y + line.h - bottom
                                         : 0;
  if (delta) {
    zx_ui_scroll_input(delta);
    returns_frame();
    ++*count;
  }
}

static void returns_edit(int first) {
  double now = zx_frame_clock();
  if (!first && now - returns_model.last_edit > returns_model.max_gap) {
    returns_model.max_gap = now - returns_model.last_edit;
  }
  returns_model.last_edit = now;
}

static void returns_expect(int index, size_t cursor, const char *step) {
  char id[64];
  returns_id(index, id, sizeof id);
  if (strcmp(zx_ui_focused_input(), id)) {
    returns_fail("%s: focused %s, expected %s", step, zx_ui_focused_input(), id);
  }
  if (!zx_ui.editor.value || strcmp(zx_ui.editor.value, returns_model.block[index])) {
    returns_fail("%s: %s holds \"%.60s\", expected \"%.60s\"", step, id,
                 zx_ui.editor.value ? zx_ui.editor.value : "(null)",
                 returns_model.block[index]);
  }
  if (zx_ui.editor.cursor != cursor || zx_ui.editor.anchor != cursor) {
    returns_fail("%s: caret %zu..%zu, expected %zu", step, zx_ui.editor.anchor,
                 zx_ui.editor.cursor, cursor);
  }
  for (int i = 0; i <= returns_model.count; i++) {
    returns_id(i, id, sizeof id);
    int node = ui_node_find(zx_ui.bundle, id);
    if (i == returns_model.count) {
      if (node >= 0) {
        returns_fail("%s: unexpected extra paragraph %s", step, id);
      }
      break;
    }
    if (node < 0) {
      returns_fail("%s: missing paragraph %s of %d", step, id, returns_model.count);
    }
    const char *value = i == index ? zx_ui.editor.value
                                   : zx_ui_node_string(&zx_ui.bundle->node[node], SEM_VALUE);
    if (strcmp(value, returns_model.block[i])) {
      returns_fail("%s: paragraph %d holds \"%.60s\", expected \"%.60s\"", step, i, value,
                   returns_model.block[i]);
    }
  }
  returns_visible(step);
  returns_model.checks++;
}

static void returns_split(int index, size_t at) {
  if (returns_model.count >= RETURNS_BLOCKS) {
    returns_fail("model full");
  }
  char *text = returns_model.block[index];
  memmove(returns_model.block + index + 2, returns_model.block + index + 1,
          (size_t)(returns_model.count - index - 1) * sizeof *returns_model.block);
  returns_model.block[index + 1] = returns_copy(text + at, strlen(text + at));
  text[at] = 0;
  returns_model.count++;
}

static size_t returns_join(int index) {
  char *head = returns_model.block[index - 1], *tail = returns_model.block[index];
  size_t at = strlen(head), n = strlen(tail);
  char *joined = malloc(at + n + 1);
  if (!joined) {
    returns_fail("out of memory");
  }
  memcpy(joined, head, at);
  memcpy(joined + at, tail, n + 1);
  free(head);
  free(tail);
  returns_model.block[index - 1] = joined;
  memmove(returns_model.block + index, returns_model.block + index + 1,
          (size_t)(returns_model.count - index - 1) * sizeof *returns_model.block);
  returns_model.count--;
  return at;
}

static void returns_replace(int index, const char *text) {
  free(returns_model.block[index]);
  returns_model.block[index] = returns_copy(text, strlen(text));
}

/* 47 wrapped lines and a long closing paragraph, as one paste. */
static char *returns_paste(void) {
  for (int i = 0; i < returns_model.count; i++) {
    free(returns_model.block[i]);
  }
  returns_model.count = 0;
  char line[160];
  for (int i = 0; i < RETURNS_LINES; i++) {
    snprintf(line, sizeof line,
             "Line %02d keeps a pasted journal paragraph long enough to wrap twice on a "
             "narrow phone screen.",
             i + 1);
    returns_model.block[returns_model.count++] = returns_copy(line, strlen(line));
  }
  char closing[2048] = "";
  for (int i = 0; i < 24; i++) {
    strcat(closing, i ? " The closing paragraph keeps going with plain words."
                      : "The closing paragraph keeps going with plain words.");
  }
  returns_model.block[returns_model.count++] = returns_copy(closing, strlen(closing));
  char *paste = returns_document();
  returns_publish(paste, (int)strlen(paste));
  returns_frame();
  int last = returns_model.count - 1;
  returns_expect(last, strlen(returns_model.block[last]), "paste");
  return paste;
}

/* Scroll the journal under the pointer until the paragraph's first line shows,
 * tap it like a user, then place the caret through the host selection path. */
static void returns_place(int index, size_t at, const char *step) {
  char id[64];
  returns_id(index, id, sizeof id);
  if (zx_ui.scroll_y) {
    returns_fail("%s: page scrolled by %d; taps assume an unscrolled page", step, zx_ui.scroll_y);
  }
  int sign = 1, flipped = 0, last = -1;
  for (int tries = 0;; tries++) {
    int node = ui_node_find(zx_ui.bundle, id);
    if (node < 0) {
      returns_fail("%s: missing %s", step, id);
    }
    Node *n = &zx_ui.bundle->node[node];
    AppClip view = n->clipped ? n->clip
                              : (AppClip){0, 0, zx_ui.bundle->scene.w, zx_ui.bundle->scene.h};
    int line = zx_ui.bundle->scene.editor.line_height > 0 ? zx_ui.bundle->scene.editor.line_height
                                                          : 26;
    if (n->y >= view.y && n->y + line <= view.y + view.h) {
      zx_ui_pointer_tap(n->x + 32, n->y + line / 2);
      returns_frame();
      break;
    }
    int above = n->y < view.y;
    int distance = above ? view.y - n->y : n->y + line - (view.y + view.h);
    if (last >= 0 && distance >= last) {
      /* The first wheel sign moved away from the paragraph: reverse once. */
      if (flipped || tries > 600) {
        returns_fail("%s: %s stays at y %d outside [%d, %d)", step, id, n->y, view.y,
                     view.y + view.h);
      }
      sign = -sign;
      flipped = 1;
    }
    last = distance;
    zx_ui_pointer_move(view.x + view.w / 2, view.y + view.h / 2);
    zx_ui_scroll_delta(0, sign * (above ? -60 : 60));
    returns_frame();
  }
  if (strcmp(zx_ui_focused_input(), id)) {
    returns_fail("%s: tap focused %s, expected %s", step, zx_ui_focused_input(), id);
  }
  zx_ui_selection((int)at, (int)at);
  returns_frame();
  returns_host_reveal(&returns_model.placement_reveals);
  returns_expect(index, at, step);
}

/* Targets: mid-word in a middle paragraph, a few words before the end of the
 * closing paragraph, and the very end of the entry. */
static void returns_target(int which, int *index, size_t *at) {
  if (which == 0) {
    *index = RETURNS_LINES / 2;
    *at = 37;
  } else {
    *index = returns_model.count - 1;
    size_t length = strlen(returns_model.block[*index]);
    *at = which == 1 ? length - 12 : length;
  }
}

/* Desktop keys: Return three times, then Backspace once per new break. */
static void returns_keys(ReturnsKey key) {
  static const char *names[] = {"middle", "near end", "end"};
  char step[96];
  for (int which = 0; which < 3; which++) {
    int index;
    size_t at;
    returns_target(which, &index, &at);
    snprintf(step, sizeof step, "keys %s place", names[which]);
    returns_place(index, at, step);
    for (int i = 0; i < RETURNS_BREAKS; i++) {
      returns_edit(i == 0);
      key(0xff0d, "\r");
      returns_frame();
      returns_split(index + i, i ? 0 : at);
      snprintf(step, sizeof step, "keys %s Return %d", names[which], i + 1);
      returns_expect(index + i + 1, 0, step);
    }
    for (int i = RETURNS_BREAKS; i > 0; i--) {
      returns_edit(0);
      key(0xff08, "\b");
      returns_frame();
      size_t caret = returns_join(index + i);
      snprintf(step, sizeof step, "keys %s Backspace %d", names[which], RETURNS_BREAKS - i + 1);
      returns_expect(index + i - 1, caret, step);
    }
    if (zx_ui.editor.cursor != at) {
      returns_fail("keys %s: caret %zu not restored to %zu", names[which], zx_ui.editor.cursor, at);
    }
  }
}

/* Android IME: compose a word at the caret, commit it with a newline, add two
 * more breaks (one as a committed newline, one as an Enter key), then remove
 * all three with Backspace forwarded at offset zero. The word stays. */
static void returns_ime(void) {
  static const char *names[] = {"middle", "near end", "end"};
  static const char word[] = "Fresh";
  char step[96];
  for (int which = 0; which < 3; which++) {
    int index;
    size_t at;
    returns_target(which, &index, &at);
    snprintf(step, sizeof step, "ime %s place", names[which]);
    returns_place(index, at, step);
    char *original = returns_copy(returns_model.block[index], strlen(returns_model.block[index]));
    size_t length = strlen(original);
    char *composed = malloc(length + sizeof word + 2);
    if (!composed) {
      returns_fail("out of memory");
    }
    /* The host publishes the whole paragraph each time the composition grows. */
    for (size_t n = 1; n < sizeof word; n++) {
      memcpy(composed, original, at);
      memcpy(composed + at, word, n);
      memcpy(composed + at + n, original + at, length - at + 1);
      returns_edit(n == 1);
      returns_publish(composed, (int)(at + n));
      returns_frame();
      returns_host_reveal(&returns_model.edit_reveals);
      returns_replace(index, composed);
      snprintf(step, sizeof step, "ime %s composing %zu", names[which], n);
      returns_expect(index, at + n, step);
    }
    free(original);
    /* Commit the composition together with a newline. */
    const char *paragraph = returns_model.block[index];
    size_t end = at + sizeof word - 1;
    length = strlen(paragraph);
    memcpy(composed, paragraph, end);
    composed[end] = '\n';
    memcpy(composed + end + 1, paragraph + end, length - end + 1);
    returns_edit(0);
    returns_publish(composed, (int)end + 1);
    returns_frame();
    returns_host_reveal(&returns_model.edit_reveals);
    returns_split(index, end);
    snprintf(step, sizeof step, "ime %s commit newline", names[which]);
    returns_expect(index + 1, 0, step);
    /* The next break arrives as an Enter key, the last as a committed newline. */
    returns_edit(0);
    zx_ui_key_event(0xff0d, "");
    returns_frame();
    returns_host_reveal(&returns_model.edit_reveals);
    returns_split(index + 1, 0);
    snprintf(step, sizeof step, "ime %s Enter key", names[which]);
    returns_expect(index + 2, 0, step);
    const char *tail = returns_model.block[index + 2];
    length = strlen(tail);
    composed = realloc(composed, length + 2);
    if (!composed) {
      returns_fail("out of memory");
    }
    composed[0] = '\n';
    memcpy(composed + 1, tail, length + 1);
    returns_edit(0);
    returns_publish(composed, 1);
    returns_frame();
    returns_host_reveal(&returns_model.edit_reveals);
    returns_split(index + 2, 0);
    snprintf(step, sizeof step, "ime %s second commit newline", names[which]);
    returns_expect(index + 3, 0, step);
    free(composed);
    for (int i = RETURNS_BREAKS; i > 0; i--) {
      returns_edit(0);
      zx_ui_key_event(0xff08, "");
      returns_frame();
      returns_host_reveal(&returns_model.edit_reveals);
      size_t caret = returns_join(index + i);
      snprintf(step, sizeof step, "ime %s Backspace %d", names[which], RETURNS_BREAKS - i + 1);
      returns_expect(index + i - 1, caret, step);
    }
    if (zx_ui.editor.cursor != end) {
      returns_fail("ime %s: caret %zu not after the word at %zu", names[which],
                   zx_ui.editor.cursor, end);
    }
    /* Moving to the next target pauses editing; Diary may save this text. */
    char name[32];
    char *document = returns_document();
    snprintf(name, sizeof name, "quiet-%d.txt", which + 1);
    returns_save(name, document);
    free(document);
  }
}

/* Write the texts a runner compares with the stored journal. */
static void returns_save(const char *name, const char *text) {
  const char *folder = getenv("DIARY_RETURNS_OUT");
  if (!folder) {
    returns_fail("DIARY_RETURNS_OUT is not set");
  }
  char path[4096];
  snprintf(path, sizeof path, "%s/%s", folder, name);
  FILE *file = fopen(path, "wb");
  if (!file || fwrite(text, 1, strlen(text), file) != strlen(text) || fclose(file)) {
    returns_fail("cannot write %s", path);
  }
}

/* One runner step: 'r' pastes, 's' runs desktop keys, 'i' the IME round. The
 * runner checks the stored journal between steps. Returns 0 for other keys. */
static int returns_step(int key, ReturnsKey desktop) {
  static char *pasted;
  if (key == 'r') {
    free(pasted);
    pasted = returns_paste();
    returns_save("paste.txt", pasted);
    printf("pasted %d paragraphs, %zu bytes\n", returns_model.count, strlen(pasted));
  } else if (key == 's') {
    if (!pasted) {
      returns_fail("desktop keys before the paste");
    }
    returns_keys(desktop);
    char *document = returns_document();
    if (strcmp(document, pasted)) {
      returns_fail("desktop keys changed the entry");
    }
    free(document);
    printf("returns keys restored the entry after %d checks, max edit gap %.0f ms, "
           "%d placement and %d edit caret reveals by the host\n",
           returns_model.checks, returns_model.max_gap, returns_model.placement_reveals,
           returns_model.edit_reveals);
  } else if (key == 'i') {
    if (!pasted) {
      returns_fail("input method before the paste");
    }
    returns_ime();
    char *document = returns_document();
    returns_save("expected.txt", document);
    free(document);
    printf("returns ime kept 3 words after %d checks, max edit gap %.0f ms, "
           "%d placement and %d edit caret reveals by the host\n",
           returns_model.checks, returns_model.max_gap, returns_model.placement_reveals,
           returns_model.edit_reveals);
  } else {
    return 0;
  }
  fflush(stdout);
  return 1;
}

#endif
