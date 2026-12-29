// SPDX-License-Identifier: GPL-2.0-only
#include "json.h"

#include <stdlib.h>
#include <string.h>

#define MAX_DEPTH 6

struct parser {
	const char *p, *stop;
	struct json *values;
	int count, room;
};

static void skip(struct parser *s)
{
	while (s->p < s->stop && strchr(" \t\r\n", *s->p) && *s->p)
		s->p++;
}

static int add(struct parser *s, enum json_type type)
{
	if (s->count == s->room) {
		int room = s->room ? s->room * 2 : 64;
		struct json *grown = realloc(s->values, room * sizeof(*grown));

		if (!grown)
			return -1;
		s->values = grown;
		s->room = room;
	}
	s->values[s->count] = (struct json){ .type = type };
	return s->count++;
}

static bool parse(struct parser *s, int depth);

static bool parse_list(struct parser *s, int at, char close, int depth)
{
	bool object = close == '}';

	s->p++;
	skip(s);
	if (s->p < s->stop && *s->p == close) {
		s->p++;
		return true;
	}
	for (;;) {
		if (object) {
			int key = s->count;

			if (!parse(s, depth) || s->values[key].type != JSON_STRING)
				return false;
			skip(s);
			if (s->p >= s->stop || *s->p++ != ':')
				return false;
		}
		if (!parse(s, depth))
			return false;
		skip(s);
		if (s->p >= s->stop)
			return false;
		if (*s->p == close) {
			s->p++;
			s->values[at].next = s->count;
			return true;
		}
		if (*s->p++ != ',')
			return false;
	}
}

static bool parse(struct parser *s, int depth)
{
	int at;

	skip(s);
	if (s->p >= s->stop || depth > MAX_DEPTH)
		return false;
	if (*s->p == '{' || *s->p == '[') {
		bool object = *s->p == '{';

		at = add(s, object ? JSON_OBJECT : JSON_ARRAY);
		if (at < 0)
			return false;
		s->values[at].next = s->count;
		return parse_list(s, at, object ? '}' : ']', depth + 1);
	}
	if (*s->p == '"') {
		const char *from = ++s->p;

		while (s->p < s->stop && *s->p != '"')
			if (*s->p++ == '\\' || (unsigned char)s->p[-1] < 32)
				return false;
		if (s->p >= s->stop || (at = add(s, JSON_STRING)) < 0)
			return false;
		s->values[at].text = from;
		s->values[at].length = s->p++ - from;
	} else {
		unsigned long long v = 0;
		const char *from = s->p;

		while (s->p < s->stop && *s->p >= '0' && *s->p <= '9') {
			unsigned d = *s->p++ - '0';

			if (v > (~0ULL - d) / 10)
				return false;
			v = v * 10 + d;
		}
		if (s->p == from || (at = add(s, JSON_NUMBER)) < 0)
			return false;
		s->values[at].number = v;
	}
	s->values[at].next = s->count;
	return true;
}

int json_parse(const char *text, size_t length, struct json **values)
{
	struct parser s = { .p = text, .stop = text + length };
	bool ok = parse(&s, 0);

	skip(&s);
	if (!ok || s.p != s.stop) {
		free(s.values);
		*values = NULL;
		return -1;
	}
	*values = s.values;
	return s.count;
}

bool json_is(const struct json *value, const char *text)
{
	return value && value->type == JSON_STRING && value->length == strlen(text) &&
	       !memcmp(value->text, text, value->length);
}

const struct json *json_get(const struct json *values, const struct json *object, const char *key,
			    enum json_type type)
{
	if (object->type != JSON_OBJECT)
		return NULL;
	for (int i = object - values + 1; i < object->next;) {
		const struct json *value = &values[values[i].next];

		if (json_is(&values[i], key))
			return value->type == type ? value : NULL;
		i = value->next;
	}
	return NULL;
}
