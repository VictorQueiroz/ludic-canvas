// Append record kinds; never renumber. All fixed fields are little-endian u32.
export const version = 1;
export const layouts = {
  Batch: ['version', 'bytes', 'count'],
  Record: ['bytes', 'kind', 'id', 'key', 'value'],
};
export const kinds = { Create: 1, Insert: 2, Update: 3, Text: 4, Remove: 5, Resource: 6 };
export const values = { Clear: 0, String: 1, Number: 2, Boolean: 3 };
export const hosts = { view: 1, text: 2, image: 3, line: 4, rects: 5, texts: 6 };
