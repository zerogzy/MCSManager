/* SPDX-License-Identifier: GPL-2.0-only */
/* As much JSON as the requests of the daemon need. */
#ifndef HIDE_HARDWARE_JSON_H
#define HIDE_HARDWARE_JSON_H

#include <stdbool.h>
#include <stddef.h>

enum json_type { JSON_NUMBER, JSON_STRING, JSON_ARRAY, JSON_OBJECT };

/*
 * Values lie in one array in the order of the text. `next` is the index behind
 * a value and everything in it. In an object keys and values alternate.
 */
struct json {
	enum json_type type;
	unsigned long long number;
	const char *text; /* of a string, not terminated */
	size_t length;
	int next;
};

/* Accepts whole numbers from 0 and strings without escapes. Returns the number of values or -1. */
int json_parse(const char *text, size_t length, struct json **values);

const struct json *json_get(const struct json *values, const struct json *object, const char *key,
			    enum json_type type);
bool json_is(const struct json *value, const char *text);

#endif
