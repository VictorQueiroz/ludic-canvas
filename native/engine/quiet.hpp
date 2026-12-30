// Yoga uses these only in its default logger. Browser reactors have no stdio.
#include <cstdio>
#define vfprintf(stream, format, args) (-1)
#define vprintf(format, args) (-1)
