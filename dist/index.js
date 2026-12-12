#!/usr/bin/env node
import yaml from 'js-yaml';
import PO from 'pofile';
import Papa from 'papaparse';
import { Parser, Language, Query } from 'web-tree-sitter';
import { join, resolve as resolve$1 } from 'path';
import { randomUUID, createHash } from 'node:crypto';
import fs$1, { readFile, writeFile as writeFile$1, link, rm, mkdir } from 'node:fs/promises';
import path$1, { join as join$1, resolve } from 'node:path';
import * as fs from 'fs/promises';
import fs__default from 'fs/promises';
import { stdin, env } from 'process';
import open from 'open';
import { homedir } from 'node:os';
import { glob } from 'glob';
import { parse, stringify } from 'yaml';
import { setTimeout as setTimeout$1 } from 'node:timers/promises';
import { Option, Command, Help } from 'commander';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { select, input, checkbox, confirm } from '@inquirer/prompts';
import fsSync from 'fs';
import ignore from 'ignore';
import { stdin as stdin$1 } from 'node:process';
import picomatch from 'picomatch';
import { pathToFileURL } from 'url';

function exists(value, message) {
  if (value === null || value === void 0) {
    throw new Error(message ?? "Assertion failed: Value is null or undefined");
  }
  return value;
}
function assertNever$1(x) {
  throw new Error(`Unexpected value: ${x}`);
}

function nonNullable(value) {
  return value !== null && value !== void 0;
}

function gatherTranslationsFromMaybeNestedObject(source, projectSeparator, skippedArrays = []) {
  const translations = /* @__PURE__ */ new Map();
  function walk(value, path, ancestors) {
    if (path !== void 0 && (typeof value === "string" || value == null)) {
      translations.set(path, { value });
      return;
    }
    if (typeof value !== "object" || value === null || ancestors.has(value))
      return;
    if (Array.isArray(value)) {
      const stringCount = countStrings(value, ancestors);
      if (stringCount)
        skippedArrays.push({ path: path ?? "(root)", stringCount });
      return;
    }
    ancestors.add(value);
    for (const [key, child] of Object.entries(value))
      walk(
        child,
        path === void 0 ? key : `${path}${projectSeparator}${key}`,
        ancestors
      );
    ancestors.delete(value);
  }
  walk(source, void 0, /* @__PURE__ */ new Set());
  return translations;
}
function countStrings(value, ancestors) {
  if (typeof value === "string") return 1;
  if (value === null || typeof value !== "object" || ancestors.has(value))
    return 0;
  ancestors.add(value);
  const values = Object.values(value);
  const count = values.reduce(
    (total, child) => total + countStrings(child, ancestors),
    0
  );
  ancestors.delete(value);
  return count;
}

function processCsv(content) {
  const { data, errors } = Papa.parse(content, {
    delimiter: ",",
    skipEmptyLines: true
  });
  const error = errors[0];
  if (error) {
    throw new Error(`Invalid CSV: ${error.message}`);
  }
  const [header, ...rows] = data;
  const columns = header?.map((column) => column.trim().toLowerCase());
  const keyColumn = columns?.indexOf("key") ?? -1;
  const valueColumn = columns?.indexOf("value") ?? -1;
  if (columns?.length !== 2 || keyColumn < 0 || valueColumn < 0) {
    throw new Error(
      'CSV must have exactly "key" and "value" headers. Remove other columns before importing.'
    );
  }
  const keys = /* @__PURE__ */ new Map();
  for (const [index, row] of rows.entries()) {
    if (row.length !== columns.length) {
      throw new Error(
        `CSV record ${index + 2} has an unexpected number of columns.`
      );
    }
    const key = row[keyColumn];
    const value = row[valueColumn];
    if (!key?.trim() || value === void 0) {
      throw new Error(
        `CSV record ${index + 2} must have a non-empty key and a value column.`
      );
    }
    if (keys.has(key)) {
      throw new Error(`Duplicate CSV key: "${key}".`);
    }
    keys.set(key, { value });
  }
  return keys;
}

let initialized = null;
async function typescriptProcessor(fileContent, projectSeparator, grammarPath) {
  if (!initialized) {
    await Parser.init(
      grammarPath ? void 0 : { locateFile: (name) => `/${name}` }
    );
    const parser2 = new Parser();
    const JavaScript2 = await Language.load(
      grammarPath ?? "/parsers/tree-sitter-tsx.wasm"
    );
    parser2.setLanguage(JavaScript2);
    initialized = { parser: parser2, JavaScript: JavaScript2 };
  }
  const { parser, JavaScript } = initialized;
  const tree = parser.parse(fileContent);
  if (!tree) {
    return { keys: /* @__PURE__ */ new Map(), fileFormat: "typescript" };
  }
  const skippedArrays = [];
  let translations = /* @__PURE__ */ new Map();
  const startingNode = findStartingNode(tree.rootNode, JavaScript);
  if (startingNode) {
    if (startingNode.type !== "object" && startingNode.type !== "array")
      throw new Error("Expected an exported translation object or array.");
    const plainObject = extractValue(startingNode);
    translations = gatherTranslationsFromMaybeNestedObject(
      plainObject,
      projectSeparator,
      skippedArrays
    );
  }
  return { keys: translations, fileFormat: "typescript", skippedArrays };
}
function findStartingNode(node, JavaScript) {
  let queryStr = `
  (export_statement (expression) @exported)
  `;
  let query = new Query(JavaScript, queryStr);
  let matches = query.matches(node);
  for (const match of matches) {
    for (const capture of match.captures) {
      if (capture.name === "exported") {
        return capture.node;
      }
    }
  }
  queryStr = `
  (expression_statement (assignment_expression left: (member_expression
    object: (identifier) @object
    property: (property_identifier) @property
  ) right: [(object) (array)] @exported))
  `;
  query = new Query(JavaScript, queryStr);
  matches = query.matches(node);
  for (const match of matches) {
    if (match.captures.some(
      (capture) => capture.name === "object" && capture.node.text === "module"
    ) && match.captures.some(
      (capture) => capture.name === "property" && capture.node.text === "exports"
    )) {
      for (const capture of match.captures) {
        if (capture.name === "exported") {
          return capture.node;
        }
      }
    }
  }
  return null;
}
function extractValue(node) {
  if (node.type === "array")
    return node.namedChildren.map((child) => child && extractValue(child));
  if (node.type === "object") {
    const entries = node.namedChildren.flatMap((child) => {
      if (child?.type !== "pair") return [];
      const key = child.childForFieldName("key");
      const value = child.childForFieldName("value");
      if (!key || !value || !["property_identifier", "string"].includes(key.type))
        return [];
      const extracted = extractValue(value);
      return extracted === void 0 ? [] : [[key.text, extracted]];
    });
    return Object.fromEntries(entries);
  }
  return node.type === "string" ? node.text.slice(1, -1) : void 0;
}

const fileProcessors = {
  csv: async (fileContent) => ({
    keys: processCsv(fileContent),
    fileFormat: "csv"
  }),
  json: async (content, separator) => processNestedObject(JSON.parse(content), separator, "json"),
  yaml: async (content, separator, options, langCode) => processYaml(content, separator, "yaml", options, langCode),
  neon: async (content, separator, options, langCode) => processYaml(content, separator, "neon", options, langCode),
  typescript: (content, separator) => typescriptProcessor(content, separator),
  po: async (fileContent, projectSeparator) => {
    const translations = /* @__PURE__ */ new Map();
    const po = PO.parse(fileContent);
    for (const item of po.items) {
      if (!item.msgid) continue;
      if (item.msgid_plural && item.msgstr.length > 1) {
        const pluralForms = ["zero", "one", "two", "few", "many", "other"];
        for (let i = 0; i < item.msgstr.length; i++) {
          if (item.msgstr[i]) {
            const pluralKey = `${item.msgid}${projectSeparator}${pluralForms[i] || i}`;
            const val = {
              value: item.msgstr[i],
              meta: {
                msgctxt: item.msgctxt,
                references: item.references,
                extractedComments: item.extractedComments,
                flags: item.flags
              }
            };
            if (item.comments.length > 0) {
              val.description = item.comments.join(" ");
            }
            translations.set(pluralKey, val);
          }
        }
      } else {
        const val = {
          value: item.msgstr[0] || null,
          meta: {
            msgctxt: item.msgctxt,
            references: item.references,
            extractedComments: item.extractedComments,
            flags: item.flags
          }
        };
        if (item.comments.length > 0) {
          val.description = item.comments.join(" ");
        }
        translations.set(item.msgid, val);
      }
    }
    return { keys: translations, fileFormat: "po" };
  },
  flutterArb: async (fileContent) => {
    const translations = /* @__PURE__ */ new Map();
    const parsed = JSON.parse(fileContent);
    for (const [key, value] of Object.entries(parsed)) {
      if (key.startsWith("@")) continue;
      if (typeof value === "string") {
        const metadata = parsed[`@${key}`];
        const description = typeof metadata?.description === "string" ? metadata.description : void 0;
        const val = {
          value,
          meta: metadata ?? {}
        };
        if (description) {
          val.description = description;
        }
        translations.set(key, val);
      } else {
        throw new Error(
          `We don't support nested objects in Flutter ARB files yet. Key: ${key}`
        );
      }
    }
    return { keys: translations, fileFormat: "flutterArb" };
  }
};
function processNestedObject(value, separator, fileFormat) {
  const skippedArrays = [];
  const keys = gatherTranslationsFromMaybeNestedObject(
    value,
    separator,
    skippedArrays
  );
  return { keys, fileFormat, skippedArrays };
}
function processYaml(content, separator, format, options, langCode) {
  const parsed = yaml.load(content, { json: true });
  if (!options?.topLevelLanguageCode)
    return processNestedObject(parsed, separator, format);
  const value = parsed && typeof parsed === "object" && langCode ? Object.getOwnPropertyDescriptor(parsed, langCode)?.value : void 0;
  const result = processNestedObject(value, separator, format);
  if (!langCode) return result;
  return {
    ...result,
    skippedArrays: result.skippedArrays.map(({ path, stringCount }) => ({
      path: path === "(root)" ? langCode : `${langCode}${separator}${path}`,
      stringCount
    }))
  };
}
async function detectAndProcessTranslationFile({
  format,
  content,
  projectSeparator,
  fileOptions,
  langCode,
  typescriptGrammarPath
}) {
  switch (format) {
    case "csv":
      return fileProcessors.csv(content, projectSeparator);
    case "json": {
      const processor = fileProcessors.json;
      return processor(content, projectSeparator, fileOptions, langCode);
    }
    case "flutterArb": {
      const processor = fileProcessors.flutterArb;
      return processor(content, projectSeparator);
    }
    case "typescript": {
      return typescriptProcessor(
        content,
        projectSeparator,
        typescriptGrammarPath
      );
    }
    case "yaml": {
      const processor = fileProcessors.yaml;
      return processor(content, projectSeparator, fileOptions, langCode);
    }
    case "neon": {
      const processor = fileProcessors.neon;
      return processor(content, projectSeparator, fileOptions, langCode);
    }
    case "po": {
      const processor = fileProcessors.po;
      return processor(content, projectSeparator, fileOptions, langCode);
    }
    default:
      return assertNever$1(format);
  }
}

function processLocalValue(value, emptyValueString) {
  if (emptyValueString != null && value === emptyValueString) {
    return null;
  }
  return value;
}

async function gatherLocalKeys({
  allFilesByPattern,
  keySeparator,
  typescriptGrammarPath,
  emptyValueString
}) {
  var _a, _b;
  const warnings = [];
  const warnedPaths = /* @__PURE__ */ new Set();
  const mergedKeysByKeyByNamespace = {};
  const mergedKeysInLocalOrder = {};
  const languagesOnLocal = /* @__PURE__ */ new Set();
  for (const allFilesForTemplate of Object.values(allFilesByPattern)) {
    for (const file of allFilesForTemplate) {
      languagesOnLocal.add(file.lang);
      const format = file.fileFormat;
      if (!format) {
        throw new Error(`File format not found`);
      }
      const processed = await detectAndProcessTranslationFile({
        content: file.content,
        format,
        projectSeparator: keySeparator,
        fileOptions: file.usedOptions ?? void 0,
        langCode: file.lang,
        typescriptGrammarPath
      });
      const { fileFormat } = processed;
      for (const { path, stringCount } of processed.skippedArrays ?? []) {
        const identity = JSON.stringify([file.path, path]);
        if (warnedPaths.has(identity)) continue;
        warnedPaths.add(identity);
        warnings.push({
          code: "unsupported_array_values",
          file: file.path,
          keyPath: path,
          skippedStrings: stringCount
        });
      }
      const keys = extendKeysWithNamespaceAndSource(
        processed.keys,
        file.namespace,
        file.source
      );
      file.fileFormat = fileFormat;
      const mergedKeysByKey = mergedKeysByKeyByNamespace[_a = file.namespace] ?? (mergedKeysByKeyByNamespace[_a] = {});
      for (const [key, val] of keys) {
        if (mergedKeysByKey[key]) {
          mergedKeysByKey[key].translations[file.lang] = {
            local: {
              value: processLocalValue(val.value, emptyValueString)
            }
          };
        } else {
          mergedKeysByKey[key] = {
            key,
            translations: {
              [file.lang]: {
                local: {
                  value: processLocalValue(val.value, emptyValueString)
                }
              }
            },
            local: {
              // filePathTemplate: pathTemplate,
              fileFormat,
              description: val.description,
              meta: val.meta,
              namespace: file.namespace,
              source: file.source
            }
          };
        }
        const fileOrder = mergedKeysInLocalOrder[_b = file.path] ?? (mergedKeysInLocalOrder[_b] = {
          lang: file.lang,
          keys: []
        });
        fileOrder.keys.push(mergedKeysByKey[key]);
      }
    }
  }
  return {
    warnings,
    languagesOnLocal,
    mergedKeysByKeyByNamespace,
    mergedKeysInLocalOrder
  };
}
function extendKeysWithNamespaceAndSource(keys, namespace, source) {
  return new Map(
    [...keys.entries()].map(([key, value]) => {
      return [
        key,
        {
          ...value,
          namespace,
          source
        }
      ];
    })
  );
}

async function gatherTransformKeys({
  transformConfigs,
  transforms,
  fileAPI,
  emptyValueString,
  cwd
}) {
  const mergedKeysByKeyByNamespace = {};
  const languagesOnLocal = /* @__PURE__ */ new Set();
  for (const config of transformConfigs) {
    const namespace = exists(config.namespace, "Transform must have namespace");
    const transform = exists(
      transforms.get(config.path),
      `Transform not loaded for "${config.path}"`
    );
    const pathPattern = config.path.replace(/^\.\//, "");
    const fullPath = cwd ? join(cwd, pathPattern) : pathPattern;
    const content = await fileAPI.readFile(fullPath);
    let result;
    try {
      result = transform.push(content);
    } catch (err) {
      throw new Error(
        `Transform push failed for "${config.path}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
    mergedKeysByKeyByNamespace[namespace] ?? (mergedKeysByKeyByNamespace[namespace] = {});
    const mergedKeysByKey = mergedKeysByKeyByNamespace[namespace];
    for (const [lang, keys] of Object.entries(result)) {
      if (config.languages && !config.languages.includes(lang)) {
        continue;
      }
      const remoteLang = config.mapLocalToRemote?.[lang] ?? lang;
      languagesOnLocal.add(remoteLang);
      for (const [key, value] of Object.entries(keys)) {
        if (mergedKeysByKey[key]) {
          mergedKeysByKey[key].translations[remoteLang] = {
            local: {
              value: processLocalValue(value, emptyValueString)
            }
          };
        } else {
          mergedKeysByKey[key] = {
            key,
            translations: {
              [remoteLang]: {
                local: {
                  value: processLocalValue(value, emptyValueString)
                }
              }
            },
            local: {
              fileFormat: "json",
              namespace,
              source: ""
            }
          };
        }
      }
    }
  }
  return { mergedKeysByKeyByNamespace, languagesOnLocal };
}

async function gatherSyncLocalKeys({
  allFilesByPattern,
  keySeparator,
  typescriptGrammarPath,
  emptyValueString,
  transformConfigs = [],
  transforms = /* @__PURE__ */ new Map(),
  fileAPI,
  cwd
}) {
  const result = await gatherLocalKeys({
    typescriptGrammarPath,
    allFilesByPattern,
    keySeparator,
    emptyValueString
  });
  const { languagesOnLocal, mergedKeysByKeyByNamespace } = result;
  const hasTransforms = transformConfigs.length > 0 && fileAPI;
  if (hasTransforms) {
    const transformResult = await gatherTransformKeys({
      transformConfigs,
      transforms,
      fileAPI,
      emptyValueString,
      cwd
    });
    for (const [ns, keys] of Object.entries(
      transformResult.mergedKeysByKeyByNamespace
    )) {
      mergedKeysByKeyByNamespace[ns] ?? (mergedKeysByKeyByNamespace[ns] = {});
      Object.assign(mergedKeysByKeyByNamespace[ns], keys);
    }
    for (const lang of transformResult.languagesOnLocal) {
      languagesOnLocal.add(lang);
    }
  }
  return result;
}

var util;
(function (util) {
    util.assertEqual = (_) => { };
    function assertIs(_arg) { }
    util.assertIs = assertIs;
    function assertNever(_x) {
        throw new Error();
    }
    util.assertNever = assertNever;
    util.arrayToEnum = (items) => {
        const obj = {};
        for (const item of items) {
            obj[item] = item;
        }
        return obj;
    };
    util.getValidEnumValues = (obj) => {
        const validKeys = util.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
        const filtered = {};
        for (const k of validKeys) {
            filtered[k] = obj[k];
        }
        return util.objectValues(filtered);
    };
    util.objectValues = (obj) => {
        return util.objectKeys(obj).map(function (e) {
            return obj[e];
        });
    };
    util.objectKeys = typeof Object.keys === "function" // eslint-disable-line ban/ban
        ? (obj) => Object.keys(obj) // eslint-disable-line ban/ban
        : (object) => {
            const keys = [];
            for (const key in object) {
                if (Object.prototype.hasOwnProperty.call(object, key)) {
                    keys.push(key);
                }
            }
            return keys;
        };
    util.find = (arr, checker) => {
        for (const item of arr) {
            if (checker(item))
                return item;
        }
        return undefined;
    };
    util.isInteger = typeof Number.isInteger === "function"
        ? (val) => Number.isInteger(val) // eslint-disable-line ban/ban
        : (val) => typeof val === "number" && Number.isFinite(val) && Math.floor(val) === val;
    function joinValues(array, separator = " | ") {
        return array.map((val) => (typeof val === "string" ? `'${val}'` : val)).join(separator);
    }
    util.joinValues = joinValues;
    util.jsonStringifyReplacer = (_, value) => {
        if (typeof value === "bigint") {
            return value.toString();
        }
        return value;
    };
})(util || (util = {}));
var objectUtil;
(function (objectUtil) {
    objectUtil.mergeShapes = (first, second) => {
        return {
            ...first,
            ...second, // second overwrites first
        };
    };
})(objectUtil || (objectUtil = {}));
const ZodParsedType = util.arrayToEnum([
    "string",
    "nan",
    "number",
    "integer",
    "float",
    "boolean",
    "date",
    "bigint",
    "symbol",
    "function",
    "undefined",
    "null",
    "array",
    "object",
    "unknown",
    "promise",
    "void",
    "never",
    "map",
    "set",
]);
const getParsedType = (data) => {
    const t = typeof data;
    switch (t) {
        case "undefined":
            return ZodParsedType.undefined;
        case "string":
            return ZodParsedType.string;
        case "number":
            return Number.isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
        case "boolean":
            return ZodParsedType.boolean;
        case "function":
            return ZodParsedType.function;
        case "bigint":
            return ZodParsedType.bigint;
        case "symbol":
            return ZodParsedType.symbol;
        case "object":
            if (Array.isArray(data)) {
                return ZodParsedType.array;
            }
            if (data === null) {
                return ZodParsedType.null;
            }
            if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
                return ZodParsedType.promise;
            }
            if (typeof Map !== "undefined" && data instanceof Map) {
                return ZodParsedType.map;
            }
            if (typeof Set !== "undefined" && data instanceof Set) {
                return ZodParsedType.set;
            }
            if (typeof Date !== "undefined" && data instanceof Date) {
                return ZodParsedType.date;
            }
            return ZodParsedType.object;
        default:
            return ZodParsedType.unknown;
    }
};

const ZodIssueCode = util.arrayToEnum([
    "invalid_type",
    "invalid_literal",
    "custom",
    "invalid_union",
    "invalid_union_discriminator",
    "invalid_enum_value",
    "unrecognized_keys",
    "invalid_arguments",
    "invalid_return_type",
    "invalid_date",
    "invalid_string",
    "too_small",
    "too_big",
    "invalid_intersection_types",
    "not_multiple_of",
    "not_finite",
]);
class ZodError extends Error {
    get errors() {
        return this.issues;
    }
    constructor(issues) {
        super();
        this.issues = [];
        this.addIssue = (sub) => {
            this.issues = [...this.issues, sub];
        };
        this.addIssues = (subs = []) => {
            this.issues = [...this.issues, ...subs];
        };
        const actualProto = new.target.prototype;
        if (Object.setPrototypeOf) {
            // eslint-disable-next-line ban/ban
            Object.setPrototypeOf(this, actualProto);
        }
        else {
            this.__proto__ = actualProto;
        }
        this.name = "ZodError";
        this.issues = issues;
    }
    format(_mapper) {
        const mapper = _mapper ||
            function (issue) {
                return issue.message;
            };
        const fieldErrors = { _errors: [] };
        const processError = (error) => {
            for (const issue of error.issues) {
                if (issue.code === "invalid_union") {
                    issue.unionErrors.map(processError);
                }
                else if (issue.code === "invalid_return_type") {
                    processError(issue.returnTypeError);
                }
                else if (issue.code === "invalid_arguments") {
                    processError(issue.argumentsError);
                }
                else if (issue.path.length === 0) {
                    fieldErrors._errors.push(mapper(issue));
                }
                else {
                    let curr = fieldErrors;
                    let i = 0;
                    while (i < issue.path.length) {
                        const el = issue.path[i];
                        const terminal = i === issue.path.length - 1;
                        if (!terminal) {
                            curr[el] = curr[el] || { _errors: [] };
                            // if (typeof el === "string") {
                            //   curr[el] = curr[el] || { _errors: [] };
                            // } else if (typeof el === "number") {
                            //   const errorArray: any = [];
                            //   errorArray._errors = [];
                            //   curr[el] = curr[el] || errorArray;
                            // }
                        }
                        else {
                            curr[el] = curr[el] || { _errors: [] };
                            curr[el]._errors.push(mapper(issue));
                        }
                        curr = curr[el];
                        i++;
                    }
                }
            }
        };
        processError(this);
        return fieldErrors;
    }
    static assert(value) {
        if (!(value instanceof ZodError)) {
            throw new Error(`Not a ZodError: ${value}`);
        }
    }
    toString() {
        return this.message;
    }
    get message() {
        return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
    }
    get isEmpty() {
        return this.issues.length === 0;
    }
    flatten(mapper = (issue) => issue.message) {
        const fieldErrors = {};
        const formErrors = [];
        for (const sub of this.issues) {
            if (sub.path.length > 0) {
                const firstEl = sub.path[0];
                fieldErrors[firstEl] = fieldErrors[firstEl] || [];
                fieldErrors[firstEl].push(mapper(sub));
            }
            else {
                formErrors.push(mapper(sub));
            }
        }
        return { formErrors, fieldErrors };
    }
    get formErrors() {
        return this.flatten();
    }
}
ZodError.create = (issues) => {
    const error = new ZodError(issues);
    return error;
};

const errorMap = (issue, _ctx) => {
    let message;
    switch (issue.code) {
        case ZodIssueCode.invalid_type:
            if (issue.received === ZodParsedType.undefined) {
                message = "Required";
            }
            else {
                message = `Expected ${issue.expected}, received ${issue.received}`;
            }
            break;
        case ZodIssueCode.invalid_literal:
            message = `Invalid literal value, expected ${JSON.stringify(issue.expected, util.jsonStringifyReplacer)}`;
            break;
        case ZodIssueCode.unrecognized_keys:
            message = `Unrecognized key(s) in object: ${util.joinValues(issue.keys, ", ")}`;
            break;
        case ZodIssueCode.invalid_union:
            message = `Invalid input`;
            break;
        case ZodIssueCode.invalid_union_discriminator:
            message = `Invalid discriminator value. Expected ${util.joinValues(issue.options)}`;
            break;
        case ZodIssueCode.invalid_enum_value:
            message = `Invalid enum value. Expected ${util.joinValues(issue.options)}, received '${issue.received}'`;
            break;
        case ZodIssueCode.invalid_arguments:
            message = `Invalid function arguments`;
            break;
        case ZodIssueCode.invalid_return_type:
            message = `Invalid function return type`;
            break;
        case ZodIssueCode.invalid_date:
            message = `Invalid date`;
            break;
        case ZodIssueCode.invalid_string:
            if (typeof issue.validation === "object") {
                if ("includes" in issue.validation) {
                    message = `Invalid input: must include "${issue.validation.includes}"`;
                    if (typeof issue.validation.position === "number") {
                        message = `${message} at one or more positions greater than or equal to ${issue.validation.position}`;
                    }
                }
                else if ("startsWith" in issue.validation) {
                    message = `Invalid input: must start with "${issue.validation.startsWith}"`;
                }
                else if ("endsWith" in issue.validation) {
                    message = `Invalid input: must end with "${issue.validation.endsWith}"`;
                }
                else {
                    util.assertNever(issue.validation);
                }
            }
            else if (issue.validation !== "regex") {
                message = `Invalid ${issue.validation}`;
            }
            else {
                message = "Invalid";
            }
            break;
        case ZodIssueCode.too_small:
            if (issue.type === "array")
                message = `Array must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `more than`} ${issue.minimum} element(s)`;
            else if (issue.type === "string")
                message = `String must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `over`} ${issue.minimum} character(s)`;
            else if (issue.type === "number")
                message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
            else if (issue.type === "bigint")
                message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
            else if (issue.type === "date")
                message = `Date must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue.minimum))}`;
            else
                message = "Invalid input";
            break;
        case ZodIssueCode.too_big:
            if (issue.type === "array")
                message = `Array must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `less than`} ${issue.maximum} element(s)`;
            else if (issue.type === "string")
                message = `String must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `under`} ${issue.maximum} character(s)`;
            else if (issue.type === "number")
                message = `Number must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
            else if (issue.type === "bigint")
                message = `BigInt must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
            else if (issue.type === "date")
                message = `Date must be ${issue.exact ? `exactly` : issue.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue.maximum))}`;
            else
                message = "Invalid input";
            break;
        case ZodIssueCode.custom:
            message = `Invalid input`;
            break;
        case ZodIssueCode.invalid_intersection_types:
            message = `Intersection results could not be merged`;
            break;
        case ZodIssueCode.not_multiple_of:
            message = `Number must be a multiple of ${issue.multipleOf}`;
            break;
        case ZodIssueCode.not_finite:
            message = "Number must be finite";
            break;
        default:
            message = _ctx.defaultError;
            util.assertNever(issue);
    }
    return { message };
};

let overrideErrorMap = errorMap;
function getErrorMap() {
    return overrideErrorMap;
}

const makeIssue = (params) => {
    const { data, path, errorMaps, issueData } = params;
    const fullPath = [...path, ...(issueData.path || [])];
    const fullIssue = {
        ...issueData,
        path: fullPath,
    };
    if (issueData.message !== undefined) {
        return {
            ...issueData,
            path: fullPath,
            message: issueData.message,
        };
    }
    let errorMessage = "";
    const maps = errorMaps
        .filter((m) => !!m)
        .slice()
        .reverse();
    for (const map of maps) {
        errorMessage = map(fullIssue, { data, defaultError: errorMessage }).message;
    }
    return {
        ...issueData,
        path: fullPath,
        message: errorMessage,
    };
};
function addIssueToContext(ctx, issueData) {
    const overrideMap = getErrorMap();
    const issue = makeIssue({
        issueData: issueData,
        data: ctx.data,
        path: ctx.path,
        errorMaps: [
            ctx.common.contextualErrorMap, // contextual error map is first priority
            ctx.schemaErrorMap, // then schema-bound map if available
            overrideMap, // then global override map
            overrideMap === errorMap ? undefined : errorMap, // then global default map
        ].filter((x) => !!x),
    });
    ctx.common.issues.push(issue);
}
class ParseStatus {
    constructor() {
        this.value = "valid";
    }
    dirty() {
        if (this.value === "valid")
            this.value = "dirty";
    }
    abort() {
        if (this.value !== "aborted")
            this.value = "aborted";
    }
    static mergeArray(status, results) {
        const arrayValue = [];
        for (const s of results) {
            if (s.status === "aborted")
                return INVALID;
            if (s.status === "dirty")
                status.dirty();
            arrayValue.push(s.value);
        }
        return { status: status.value, value: arrayValue };
    }
    static async mergeObjectAsync(status, pairs) {
        const syncPairs = [];
        for (const pair of pairs) {
            const key = await pair.key;
            const value = await pair.value;
            syncPairs.push({
                key,
                value,
            });
        }
        return ParseStatus.mergeObjectSync(status, syncPairs);
    }
    static mergeObjectSync(status, pairs) {
        const finalObject = {};
        for (const pair of pairs) {
            const { key, value } = pair;
            if (key.status === "aborted")
                return INVALID;
            if (value.status === "aborted")
                return INVALID;
            if (key.status === "dirty")
                status.dirty();
            if (value.status === "dirty")
                status.dirty();
            if (key.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
                finalObject[key.value] = value.value;
            }
        }
        return { status: status.value, value: finalObject };
    }
}
const INVALID = Object.freeze({
    status: "aborted",
});
const DIRTY = (value) => ({ status: "dirty", value });
const OK = (value) => ({ status: "valid", value });
const isAborted = (x) => x.status === "aborted";
const isDirty = (x) => x.status === "dirty";
const isValid = (x) => x.status === "valid";
const isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;

var errorUtil;
(function (errorUtil) {
    errorUtil.errToObj = (message) => typeof message === "string" ? { message } : message || {};
    // biome-ignore lint:
    errorUtil.toString = (message) => typeof message === "string" ? message : message?.message;
})(errorUtil || (errorUtil = {}));

class ParseInputLazyPath {
    constructor(parent, value, path, key) {
        this._cachedPath = [];
        this.parent = parent;
        this.data = value;
        this._path = path;
        this._key = key;
    }
    get path() {
        if (!this._cachedPath.length) {
            if (Array.isArray(this._key)) {
                this._cachedPath.push(...this._path, ...this._key);
            }
            else {
                this._cachedPath.push(...this._path, this._key);
            }
        }
        return this._cachedPath;
    }
}
const handleResult = (ctx, result) => {
    if (isValid(result)) {
        return { success: true, data: result.value };
    }
    else {
        if (!ctx.common.issues.length) {
            throw new Error("Validation failed but no issues detected.");
        }
        return {
            success: false,
            get error() {
                if (this._error)
                    return this._error;
                const error = new ZodError(ctx.common.issues);
                this._error = error;
                return this._error;
            },
        };
    }
};
function processCreateParams(params) {
    if (!params)
        return {};
    const { errorMap, invalid_type_error, required_error, description } = params;
    if (errorMap && (invalid_type_error || required_error)) {
        throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
    }
    if (errorMap)
        return { errorMap: errorMap, description };
    const customMap = (iss, ctx) => {
        const { message } = params;
        if (iss.code === "invalid_enum_value") {
            return { message: message ?? ctx.defaultError };
        }
        if (typeof ctx.data === "undefined") {
            return { message: message ?? required_error ?? ctx.defaultError };
        }
        if (iss.code !== "invalid_type")
            return { message: ctx.defaultError };
        return { message: message ?? invalid_type_error ?? ctx.defaultError };
    };
    return { errorMap: customMap, description };
}
class ZodType {
    get description() {
        return this._def.description;
    }
    _getType(input) {
        return getParsedType(input.data);
    }
    _getOrReturnCtx(input, ctx) {
        return (ctx || {
            common: input.parent.common,
            data: input.data,
            parsedType: getParsedType(input.data),
            schemaErrorMap: this._def.errorMap,
            path: input.path,
            parent: input.parent,
        });
    }
    _processInputParams(input) {
        return {
            status: new ParseStatus(),
            ctx: {
                common: input.parent.common,
                data: input.data,
                parsedType: getParsedType(input.data),
                schemaErrorMap: this._def.errorMap,
                path: input.path,
                parent: input.parent,
            },
        };
    }
    _parseSync(input) {
        const result = this._parse(input);
        if (isAsync(result)) {
            throw new Error("Synchronous parse encountered promise.");
        }
        return result;
    }
    _parseAsync(input) {
        const result = this._parse(input);
        return Promise.resolve(result);
    }
    parse(data, params) {
        const result = this.safeParse(data, params);
        if (result.success)
            return result.data;
        throw result.error;
    }
    safeParse(data, params) {
        const ctx = {
            common: {
                issues: [],
                async: params?.async ?? false,
                contextualErrorMap: params?.errorMap,
            },
            path: params?.path || [],
            schemaErrorMap: this._def.errorMap,
            parent: null,
            data,
            parsedType: getParsedType(data),
        };
        const result = this._parseSync({ data, path: ctx.path, parent: ctx });
        return handleResult(ctx, result);
    }
    "~validate"(data) {
        const ctx = {
            common: {
                issues: [],
                async: !!this["~standard"].async,
            },
            path: [],
            schemaErrorMap: this._def.errorMap,
            parent: null,
            data,
            parsedType: getParsedType(data),
        };
        if (!this["~standard"].async) {
            try {
                const result = this._parseSync({ data, path: [], parent: ctx });
                return isValid(result)
                    ? {
                        value: result.value,
                    }
                    : {
                        issues: ctx.common.issues,
                    };
            }
            catch (err) {
                if (err?.message?.toLowerCase()?.includes("encountered")) {
                    this["~standard"].async = true;
                }
                ctx.common = {
                    issues: [],
                    async: true,
                };
            }
        }
        return this._parseAsync({ data, path: [], parent: ctx }).then((result) => isValid(result)
            ? {
                value: result.value,
            }
            : {
                issues: ctx.common.issues,
            });
    }
    async parseAsync(data, params) {
        const result = await this.safeParseAsync(data, params);
        if (result.success)
            return result.data;
        throw result.error;
    }
    async safeParseAsync(data, params) {
        const ctx = {
            common: {
                issues: [],
                contextualErrorMap: params?.errorMap,
                async: true,
            },
            path: params?.path || [],
            schemaErrorMap: this._def.errorMap,
            parent: null,
            data,
            parsedType: getParsedType(data),
        };
        const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
        const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
        return handleResult(ctx, result);
    }
    refine(check, message) {
        const getIssueProperties = (val) => {
            if (typeof message === "string" || typeof message === "undefined") {
                return { message };
            }
            else if (typeof message === "function") {
                return message(val);
            }
            else {
                return message;
            }
        };
        return this._refinement((val, ctx) => {
            const result = check(val);
            const setError = () => ctx.addIssue({
                code: ZodIssueCode.custom,
                ...getIssueProperties(val),
            });
            if (typeof Promise !== "undefined" && result instanceof Promise) {
                return result.then((data) => {
                    if (!data) {
                        setError();
                        return false;
                    }
                    else {
                        return true;
                    }
                });
            }
            if (!result) {
                setError();
                return false;
            }
            else {
                return true;
            }
        });
    }
    refinement(check, refinementData) {
        return this._refinement((val, ctx) => {
            if (!check(val)) {
                ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
                return false;
            }
            else {
                return true;
            }
        });
    }
    _refinement(refinement) {
        return new ZodEffects({
            schema: this,
            typeName: ZodFirstPartyTypeKind.ZodEffects,
            effect: { type: "refinement", refinement },
        });
    }
    superRefine(refinement) {
        return this._refinement(refinement);
    }
    constructor(def) {
        /** Alias of safeParseAsync */
        this.spa = this.safeParseAsync;
        this._def = def;
        this.parse = this.parse.bind(this);
        this.safeParse = this.safeParse.bind(this);
        this.parseAsync = this.parseAsync.bind(this);
        this.safeParseAsync = this.safeParseAsync.bind(this);
        this.spa = this.spa.bind(this);
        this.refine = this.refine.bind(this);
        this.refinement = this.refinement.bind(this);
        this.superRefine = this.superRefine.bind(this);
        this.optional = this.optional.bind(this);
        this.nullable = this.nullable.bind(this);
        this.nullish = this.nullish.bind(this);
        this.array = this.array.bind(this);
        this.promise = this.promise.bind(this);
        this.or = this.or.bind(this);
        this.and = this.and.bind(this);
        this.transform = this.transform.bind(this);
        this.brand = this.brand.bind(this);
        this.default = this.default.bind(this);
        this.catch = this.catch.bind(this);
        this.describe = this.describe.bind(this);
        this.pipe = this.pipe.bind(this);
        this.readonly = this.readonly.bind(this);
        this.isNullable = this.isNullable.bind(this);
        this.isOptional = this.isOptional.bind(this);
        this["~standard"] = {
            version: 1,
            vendor: "zod",
            validate: (data) => this["~validate"](data),
        };
    }
    optional() {
        return ZodOptional.create(this, this._def);
    }
    nullable() {
        return ZodNullable.create(this, this._def);
    }
    nullish() {
        return this.nullable().optional();
    }
    array() {
        return ZodArray.create(this);
    }
    promise() {
        return ZodPromise.create(this, this._def);
    }
    or(option) {
        return ZodUnion.create([this, option], this._def);
    }
    and(incoming) {
        return ZodIntersection.create(this, incoming, this._def);
    }
    transform(transform) {
        return new ZodEffects({
            ...processCreateParams(this._def),
            schema: this,
            typeName: ZodFirstPartyTypeKind.ZodEffects,
            effect: { type: "transform", transform },
        });
    }
    default(def) {
        const defaultValueFunc = typeof def === "function" ? def : () => def;
        return new ZodDefault({
            ...processCreateParams(this._def),
            innerType: this,
            defaultValue: defaultValueFunc,
            typeName: ZodFirstPartyTypeKind.ZodDefault,
        });
    }
    brand() {
        return new ZodBranded({
            typeName: ZodFirstPartyTypeKind.ZodBranded,
            type: this,
            ...processCreateParams(this._def),
        });
    }
    catch(def) {
        const catchValueFunc = typeof def === "function" ? def : () => def;
        return new ZodCatch({
            ...processCreateParams(this._def),
            innerType: this,
            catchValue: catchValueFunc,
            typeName: ZodFirstPartyTypeKind.ZodCatch,
        });
    }
    describe(description) {
        const This = this.constructor;
        return new This({
            ...this._def,
            description,
        });
    }
    pipe(target) {
        return ZodPipeline.create(this, target);
    }
    readonly() {
        return ZodReadonly.create(this);
    }
    isOptional() {
        return this.safeParse(undefined).success;
    }
    isNullable() {
        return this.safeParse(null).success;
    }
}
const cuidRegex = /^c[^\s-]{8,}$/i;
const cuid2Regex = /^[0-9a-z]+$/;
const ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
// const uuidRegex =
//   /^([a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}|00000000-0000-0000-0000-000000000000)$/i;
const uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
const nanoidRegex = /^[a-z0-9_-]{21}$/i;
const jwtRegex = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]*$/;
const durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
// from https://stackoverflow.com/a/46181/1550155
// old version: too slow, didn't support unicode
// const emailRegex = /^((([a-z]|\d|[!#\$%&'\*\+\-\/=\?\^_`{\|}~]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])+(\.([a-z]|\d|[!#\$%&'\*\+\-\/=\?\^_`{\|}~]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])+)*)|((\x22)((((\x20|\x09)*(\x0d\x0a))?(\x20|\x09)+)?(([\x01-\x08\x0b\x0c\x0e-\x1f\x7f]|\x21|[\x23-\x5b]|[\x5d-\x7e]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(\\([\x01-\x09\x0b\x0c\x0d-\x7f]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF]))))*(((\x20|\x09)*(\x0d\x0a))?(\x20|\x09)+)?(\x22)))@((([a-z]|\d|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(([a-z]|\d|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])*([a-z]|\d|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])))\.)+(([a-z]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])|(([a-z]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])([a-z]|\d|-|\.|_|~|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])*([a-z]|[\u00A0-\uD7FF\uF900-\uFDCF\uFDF0-\uFFEF])))$/i;
//old email regex
// const emailRegex = /^(([^<>()[\].,;:\s@"]+(\.[^<>()[\].,;:\s@"]+)*)|(".+"))@((?!-)([^<>()[\].,;:\s@"]+\.)+[^<>()[\].,;:\s@"]{1,})[^-<>()[\].,;:\s@"]$/i;
// eslint-disable-next-line
// const emailRegex =
//   /^(([^<>()[\]\\.,;:\s@\"]+(\.[^<>()[\]\\.,;:\s@\"]+)*)|(\".+\"))@((\[(((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2}))\.){3}((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2}))\])|(\[IPv6:(([a-f0-9]{1,4}:){7}|::([a-f0-9]{1,4}:){0,6}|([a-f0-9]{1,4}:){1}:([a-f0-9]{1,4}:){0,5}|([a-f0-9]{1,4}:){2}:([a-f0-9]{1,4}:){0,4}|([a-f0-9]{1,4}:){3}:([a-f0-9]{1,4}:){0,3}|([a-f0-9]{1,4}:){4}:([a-f0-9]{1,4}:){0,2}|([a-f0-9]{1,4}:){5}:([a-f0-9]{1,4}:){0,1})([a-f0-9]{1,4}|(((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2}))\.){3}((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2})))\])|([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])*(\.[A-Za-z]{2,})+))$/;
// const emailRegex =
//   /^[a-zA-Z0-9\.\!\#\$\%\&\'\*\+\/\=\?\^\_\`\{\|\}\~\-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
// const emailRegex =
//   /^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*|"(?:[\x01-\x08\x0b\x0c\x0e-\x1f\x21\x23-\x5b\x5d-\x7f]|\\[\x01-\x09\x0b\x0c\x0e-\x7f])*")@(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?|\[(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?|[a-z0-9-]*[a-z0-9]:(?:[\x01-\x08\x0b\x0c\x0e-\x1f\x21-\x5a\x53-\x7f]|\\[\x01-\x09\x0b\x0c\x0e-\x7f])+)\])$/i;
const emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
// const emailRegex =
//   /^[a-z0-9.!#$%&’*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9\-]+)*$/i;
// from https://thekevinscott.com/emojis-in-javascript/#writing-a-regular-expression
const _emojiRegex = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
let emojiRegex;
// faster, simpler, safer
const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
const ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/(3[0-2]|[12]?[0-9])$/;
// const ipv6Regex =
// /^(([a-f0-9]{1,4}:){7}|::([a-f0-9]{1,4}:){0,6}|([a-f0-9]{1,4}:){1}:([a-f0-9]{1,4}:){0,5}|([a-f0-9]{1,4}:){2}:([a-f0-9]{1,4}:){0,4}|([a-f0-9]{1,4}:){3}:([a-f0-9]{1,4}:){0,3}|([a-f0-9]{1,4}:){4}:([a-f0-9]{1,4}:){0,2}|([a-f0-9]{1,4}:){5}:([a-f0-9]{1,4}:){0,1})([a-f0-9]{1,4}|(((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2}))\.){3}((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2})))$/;
const ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
const ipv6CidrRegex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
// https://stackoverflow.com/questions/7860392/determine-if-string-is-in-base64-using-javascript
const base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
// https://base64.guru/standards/base64url
const base64urlRegex = /^([0-9a-zA-Z-_]{4})*(([0-9a-zA-Z-_]{2}(==)?)|([0-9a-zA-Z-_]{3}(=)?))?$/;
// simple
// const dateRegexSource = `\\d{4}-\\d{2}-\\d{2}`;
// no leap year validation
// const dateRegexSource = `\\d{4}-((0[13578]|10|12)-31|(0[13-9]|1[0-2])-30|(0[1-9]|1[0-2])-(0[1-9]|1\\d|2\\d))`;
// with leap year validation
const dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
const dateRegex = new RegExp(`^${dateRegexSource}$`);
function timeRegexSource(args) {
    let secondsRegexSource = `[0-5]\\d`;
    if (args.precision) {
        secondsRegexSource = `${secondsRegexSource}\\.\\d{${args.precision}}`;
    }
    else if (args.precision == null) {
        secondsRegexSource = `${secondsRegexSource}(\\.\\d+)?`;
    }
    const secondsQuantifier = args.precision ? "+" : "?"; // require seconds if precision is nonzero
    return `([01]\\d|2[0-3]):[0-5]\\d(:${secondsRegexSource})${secondsQuantifier}`;
}
function timeRegex(args) {
    return new RegExp(`^${timeRegexSource(args)}$`);
}
// Adapted from https://stackoverflow.com/a/3143231
function datetimeRegex(args) {
    let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
    const opts = [];
    opts.push(args.local ? `Z?` : `Z`);
    if (args.offset)
        opts.push(`([+-]\\d{2}:?\\d{2})`);
    regex = `${regex}(${opts.join("|")})`;
    return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version) {
    if ((version === "v4" || !version) && ipv4Regex.test(ip)) {
        return true;
    }
    if ((version === "v6" || !version) && ipv6Regex.test(ip)) {
        return true;
    }
    return false;
}
function isValidJWT(jwt, alg) {
    if (!jwtRegex.test(jwt))
        return false;
    try {
        const [header] = jwt.split(".");
        if (!header)
            return false;
        // Convert base64url to base64
        const base64 = header
            .replace(/-/g, "+")
            .replace(/_/g, "/")
            .padEnd(header.length + ((4 - (header.length % 4)) % 4), "=");
        const decoded = JSON.parse(atob(base64));
        if (typeof decoded !== "object" || decoded === null)
            return false;
        if ("typ" in decoded && decoded?.typ !== "JWT")
            return false;
        if (!decoded.alg)
            return false;
        if (alg && decoded.alg !== alg)
            return false;
        return true;
    }
    catch {
        return false;
    }
}
function isValidCidr(ip, version) {
    if ((version === "v4" || !version) && ipv4CidrRegex.test(ip)) {
        return true;
    }
    if ((version === "v6" || !version) && ipv6CidrRegex.test(ip)) {
        return true;
    }
    return false;
}
class ZodString extends ZodType {
    _parse(input) {
        if (this._def.coerce) {
            input.data = String(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.string) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.string,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const status = new ParseStatus();
        let ctx = undefined;
        for (const check of this._def.checks) {
            if (check.kind === "min") {
                if (input.data.length < check.value) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_small,
                        minimum: check.value,
                        type: "string",
                        inclusive: true,
                        exact: false,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "max") {
                if (input.data.length > check.value) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_big,
                        maximum: check.value,
                        type: "string",
                        inclusive: true,
                        exact: false,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "length") {
                const tooBig = input.data.length > check.value;
                const tooSmall = input.data.length < check.value;
                if (tooBig || tooSmall) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    if (tooBig) {
                        addIssueToContext(ctx, {
                            code: ZodIssueCode.too_big,
                            maximum: check.value,
                            type: "string",
                            inclusive: true,
                            exact: true,
                            message: check.message,
                        });
                    }
                    else if (tooSmall) {
                        addIssueToContext(ctx, {
                            code: ZodIssueCode.too_small,
                            minimum: check.value,
                            type: "string",
                            inclusive: true,
                            exact: true,
                            message: check.message,
                        });
                    }
                    status.dirty();
                }
            }
            else if (check.kind === "email") {
                if (!emailRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "email",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "emoji") {
                if (!emojiRegex) {
                    emojiRegex = new RegExp(_emojiRegex, "u");
                }
                if (!emojiRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "emoji",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "uuid") {
                if (!uuidRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "uuid",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "nanoid") {
                if (!nanoidRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "nanoid",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "cuid") {
                if (!cuidRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "cuid",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "cuid2") {
                if (!cuid2Regex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "cuid2",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "ulid") {
                if (!ulidRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "ulid",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "url") {
                try {
                    new URL(input.data);
                }
                catch {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "url",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "regex") {
                check.regex.lastIndex = 0;
                const testResult = check.regex.test(input.data);
                if (!testResult) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "regex",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "trim") {
                input.data = input.data.trim();
            }
            else if (check.kind === "includes") {
                if (!input.data.includes(check.value, check.position)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_string,
                        validation: { includes: check.value, position: check.position },
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "toLowerCase") {
                input.data = input.data.toLowerCase();
            }
            else if (check.kind === "toUpperCase") {
                input.data = input.data.toUpperCase();
            }
            else if (check.kind === "startsWith") {
                if (!input.data.startsWith(check.value)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_string,
                        validation: { startsWith: check.value },
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "endsWith") {
                if (!input.data.endsWith(check.value)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_string,
                        validation: { endsWith: check.value },
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "datetime") {
                const regex = datetimeRegex(check);
                if (!regex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_string,
                        validation: "datetime",
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "date") {
                const regex = dateRegex;
                if (!regex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_string,
                        validation: "date",
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "time") {
                const regex = timeRegex(check);
                if (!regex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_string,
                        validation: "time",
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "duration") {
                if (!durationRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "duration",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "ip") {
                if (!isValidIP(input.data, check.version)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "ip",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "jwt") {
                if (!isValidJWT(input.data, check.alg)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "jwt",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "cidr") {
                if (!isValidCidr(input.data, check.version)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "cidr",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "base64") {
                if (!base64Regex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "base64",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "base64url") {
                if (!base64urlRegex.test(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        validation: "base64url",
                        code: ZodIssueCode.invalid_string,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else {
                util.assertNever(check);
            }
        }
        return { status: status.value, value: input.data };
    }
    _regex(regex, validation, message) {
        return this.refinement((data) => regex.test(data), {
            validation,
            code: ZodIssueCode.invalid_string,
            ...errorUtil.errToObj(message),
        });
    }
    _addCheck(check) {
        return new ZodString({
            ...this._def,
            checks: [...this._def.checks, check],
        });
    }
    email(message) {
        return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
    }
    url(message) {
        return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
    }
    emoji(message) {
        return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
    }
    uuid(message) {
        return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
    }
    nanoid(message) {
        return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
    }
    cuid(message) {
        return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
    }
    cuid2(message) {
        return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
    }
    ulid(message) {
        return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
    }
    base64(message) {
        return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
    }
    base64url(message) {
        // base64url encoding is a modification of base64 that can safely be used in URLs and filenames
        return this._addCheck({
            kind: "base64url",
            ...errorUtil.errToObj(message),
        });
    }
    jwt(options) {
        return this._addCheck({ kind: "jwt", ...errorUtil.errToObj(options) });
    }
    ip(options) {
        return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options) });
    }
    cidr(options) {
        return this._addCheck({ kind: "cidr", ...errorUtil.errToObj(options) });
    }
    datetime(options) {
        if (typeof options === "string") {
            return this._addCheck({
                kind: "datetime",
                precision: null,
                offset: false,
                local: false,
                message: options,
            });
        }
        return this._addCheck({
            kind: "datetime",
            precision: typeof options?.precision === "undefined" ? null : options?.precision,
            offset: options?.offset ?? false,
            local: options?.local ?? false,
            ...errorUtil.errToObj(options?.message),
        });
    }
    date(message) {
        return this._addCheck({ kind: "date", message });
    }
    time(options) {
        if (typeof options === "string") {
            return this._addCheck({
                kind: "time",
                precision: null,
                message: options,
            });
        }
        return this._addCheck({
            kind: "time",
            precision: typeof options?.precision === "undefined" ? null : options?.precision,
            ...errorUtil.errToObj(options?.message),
        });
    }
    duration(message) {
        return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
    }
    regex(regex, message) {
        return this._addCheck({
            kind: "regex",
            regex: regex,
            ...errorUtil.errToObj(message),
        });
    }
    includes(value, options) {
        return this._addCheck({
            kind: "includes",
            value: value,
            position: options?.position,
            ...errorUtil.errToObj(options?.message),
        });
    }
    startsWith(value, message) {
        return this._addCheck({
            kind: "startsWith",
            value: value,
            ...errorUtil.errToObj(message),
        });
    }
    endsWith(value, message) {
        return this._addCheck({
            kind: "endsWith",
            value: value,
            ...errorUtil.errToObj(message),
        });
    }
    min(minLength, message) {
        return this._addCheck({
            kind: "min",
            value: minLength,
            ...errorUtil.errToObj(message),
        });
    }
    max(maxLength, message) {
        return this._addCheck({
            kind: "max",
            value: maxLength,
            ...errorUtil.errToObj(message),
        });
    }
    length(len, message) {
        return this._addCheck({
            kind: "length",
            value: len,
            ...errorUtil.errToObj(message),
        });
    }
    /**
     * Equivalent to `.min(1)`
     */
    nonempty(message) {
        return this.min(1, errorUtil.errToObj(message));
    }
    trim() {
        return new ZodString({
            ...this._def,
            checks: [...this._def.checks, { kind: "trim" }],
        });
    }
    toLowerCase() {
        return new ZodString({
            ...this._def,
            checks: [...this._def.checks, { kind: "toLowerCase" }],
        });
    }
    toUpperCase() {
        return new ZodString({
            ...this._def,
            checks: [...this._def.checks, { kind: "toUpperCase" }],
        });
    }
    get isDatetime() {
        return !!this._def.checks.find((ch) => ch.kind === "datetime");
    }
    get isDate() {
        return !!this._def.checks.find((ch) => ch.kind === "date");
    }
    get isTime() {
        return !!this._def.checks.find((ch) => ch.kind === "time");
    }
    get isDuration() {
        return !!this._def.checks.find((ch) => ch.kind === "duration");
    }
    get isEmail() {
        return !!this._def.checks.find((ch) => ch.kind === "email");
    }
    get isURL() {
        return !!this._def.checks.find((ch) => ch.kind === "url");
    }
    get isEmoji() {
        return !!this._def.checks.find((ch) => ch.kind === "emoji");
    }
    get isUUID() {
        return !!this._def.checks.find((ch) => ch.kind === "uuid");
    }
    get isNANOID() {
        return !!this._def.checks.find((ch) => ch.kind === "nanoid");
    }
    get isCUID() {
        return !!this._def.checks.find((ch) => ch.kind === "cuid");
    }
    get isCUID2() {
        return !!this._def.checks.find((ch) => ch.kind === "cuid2");
    }
    get isULID() {
        return !!this._def.checks.find((ch) => ch.kind === "ulid");
    }
    get isIP() {
        return !!this._def.checks.find((ch) => ch.kind === "ip");
    }
    get isCIDR() {
        return !!this._def.checks.find((ch) => ch.kind === "cidr");
    }
    get isBase64() {
        return !!this._def.checks.find((ch) => ch.kind === "base64");
    }
    get isBase64url() {
        // base64url encoding is a modification of base64 that can safely be used in URLs and filenames
        return !!this._def.checks.find((ch) => ch.kind === "base64url");
    }
    get minLength() {
        let min = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "min") {
                if (min === null || ch.value > min)
                    min = ch.value;
            }
        }
        return min;
    }
    get maxLength() {
        let max = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "max") {
                if (max === null || ch.value < max)
                    max = ch.value;
            }
        }
        return max;
    }
}
ZodString.create = (params) => {
    return new ZodString({
        checks: [],
        typeName: ZodFirstPartyTypeKind.ZodString,
        coerce: params?.coerce ?? false,
        ...processCreateParams(params),
    });
};
// https://stackoverflow.com/questions/3966484/why-does-modulus-operator-return-fractional-number-in-javascript/31711034#31711034
function floatSafeRemainder(val, step) {
    const valDecCount = (val.toString().split(".")[1] || "").length;
    const stepDecCount = (step.toString().split(".")[1] || "").length;
    const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
    const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
    const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
    return (valInt % stepInt) / 10 ** decCount;
}
class ZodNumber extends ZodType {
    constructor() {
        super(...arguments);
        this.min = this.gte;
        this.max = this.lte;
        this.step = this.multipleOf;
    }
    _parse(input) {
        if (this._def.coerce) {
            input.data = Number(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.number) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.number,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        let ctx = undefined;
        const status = new ParseStatus();
        for (const check of this._def.checks) {
            if (check.kind === "int") {
                if (!util.isInteger(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.invalid_type,
                        expected: "integer",
                        received: "float",
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "min") {
                const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
                if (tooSmall) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_small,
                        minimum: check.value,
                        type: "number",
                        inclusive: check.inclusive,
                        exact: false,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "max") {
                const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
                if (tooBig) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_big,
                        maximum: check.value,
                        type: "number",
                        inclusive: check.inclusive,
                        exact: false,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "multipleOf") {
                if (floatSafeRemainder(input.data, check.value) !== 0) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.not_multiple_of,
                        multipleOf: check.value,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "finite") {
                if (!Number.isFinite(input.data)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.not_finite,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else {
                util.assertNever(check);
            }
        }
        return { status: status.value, value: input.data };
    }
    gte(value, message) {
        return this.setLimit("min", value, true, errorUtil.toString(message));
    }
    gt(value, message) {
        return this.setLimit("min", value, false, errorUtil.toString(message));
    }
    lte(value, message) {
        return this.setLimit("max", value, true, errorUtil.toString(message));
    }
    lt(value, message) {
        return this.setLimit("max", value, false, errorUtil.toString(message));
    }
    setLimit(kind, value, inclusive, message) {
        return new ZodNumber({
            ...this._def,
            checks: [
                ...this._def.checks,
                {
                    kind,
                    value,
                    inclusive,
                    message: errorUtil.toString(message),
                },
            ],
        });
    }
    _addCheck(check) {
        return new ZodNumber({
            ...this._def,
            checks: [...this._def.checks, check],
        });
    }
    int(message) {
        return this._addCheck({
            kind: "int",
            message: errorUtil.toString(message),
        });
    }
    positive(message) {
        return this._addCheck({
            kind: "min",
            value: 0,
            inclusive: false,
            message: errorUtil.toString(message),
        });
    }
    negative(message) {
        return this._addCheck({
            kind: "max",
            value: 0,
            inclusive: false,
            message: errorUtil.toString(message),
        });
    }
    nonpositive(message) {
        return this._addCheck({
            kind: "max",
            value: 0,
            inclusive: true,
            message: errorUtil.toString(message),
        });
    }
    nonnegative(message) {
        return this._addCheck({
            kind: "min",
            value: 0,
            inclusive: true,
            message: errorUtil.toString(message),
        });
    }
    multipleOf(value, message) {
        return this._addCheck({
            kind: "multipleOf",
            value: value,
            message: errorUtil.toString(message),
        });
    }
    finite(message) {
        return this._addCheck({
            kind: "finite",
            message: errorUtil.toString(message),
        });
    }
    safe(message) {
        return this._addCheck({
            kind: "min",
            inclusive: true,
            value: Number.MIN_SAFE_INTEGER,
            message: errorUtil.toString(message),
        })._addCheck({
            kind: "max",
            inclusive: true,
            value: Number.MAX_SAFE_INTEGER,
            message: errorUtil.toString(message),
        });
    }
    get minValue() {
        let min = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "min") {
                if (min === null || ch.value > min)
                    min = ch.value;
            }
        }
        return min;
    }
    get maxValue() {
        let max = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "max") {
                if (max === null || ch.value < max)
                    max = ch.value;
            }
        }
        return max;
    }
    get isInt() {
        return !!this._def.checks.find((ch) => ch.kind === "int" || (ch.kind === "multipleOf" && util.isInteger(ch.value)));
    }
    get isFinite() {
        let max = null;
        let min = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
                return true;
            }
            else if (ch.kind === "min") {
                if (min === null || ch.value > min)
                    min = ch.value;
            }
            else if (ch.kind === "max") {
                if (max === null || ch.value < max)
                    max = ch.value;
            }
        }
        return Number.isFinite(min) && Number.isFinite(max);
    }
}
ZodNumber.create = (params) => {
    return new ZodNumber({
        checks: [],
        typeName: ZodFirstPartyTypeKind.ZodNumber,
        coerce: params?.coerce || false,
        ...processCreateParams(params),
    });
};
class ZodBigInt extends ZodType {
    constructor() {
        super(...arguments);
        this.min = this.gte;
        this.max = this.lte;
    }
    _parse(input) {
        if (this._def.coerce) {
            try {
                input.data = BigInt(input.data);
            }
            catch {
                return this._getInvalidInput(input);
            }
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.bigint) {
            return this._getInvalidInput(input);
        }
        let ctx = undefined;
        const status = new ParseStatus();
        for (const check of this._def.checks) {
            if (check.kind === "min") {
                const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
                if (tooSmall) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_small,
                        type: "bigint",
                        minimum: check.value,
                        inclusive: check.inclusive,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "max") {
                const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
                if (tooBig) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_big,
                        type: "bigint",
                        maximum: check.value,
                        inclusive: check.inclusive,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "multipleOf") {
                if (input.data % check.value !== BigInt(0)) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.not_multiple_of,
                        multipleOf: check.value,
                        message: check.message,
                    });
                    status.dirty();
                }
            }
            else {
                util.assertNever(check);
            }
        }
        return { status: status.value, value: input.data };
    }
    _getInvalidInput(input) {
        const ctx = this._getOrReturnCtx(input);
        addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.bigint,
            received: ctx.parsedType,
        });
        return INVALID;
    }
    gte(value, message) {
        return this.setLimit("min", value, true, errorUtil.toString(message));
    }
    gt(value, message) {
        return this.setLimit("min", value, false, errorUtil.toString(message));
    }
    lte(value, message) {
        return this.setLimit("max", value, true, errorUtil.toString(message));
    }
    lt(value, message) {
        return this.setLimit("max", value, false, errorUtil.toString(message));
    }
    setLimit(kind, value, inclusive, message) {
        return new ZodBigInt({
            ...this._def,
            checks: [
                ...this._def.checks,
                {
                    kind,
                    value,
                    inclusive,
                    message: errorUtil.toString(message),
                },
            ],
        });
    }
    _addCheck(check) {
        return new ZodBigInt({
            ...this._def,
            checks: [...this._def.checks, check],
        });
    }
    positive(message) {
        return this._addCheck({
            kind: "min",
            value: BigInt(0),
            inclusive: false,
            message: errorUtil.toString(message),
        });
    }
    negative(message) {
        return this._addCheck({
            kind: "max",
            value: BigInt(0),
            inclusive: false,
            message: errorUtil.toString(message),
        });
    }
    nonpositive(message) {
        return this._addCheck({
            kind: "max",
            value: BigInt(0),
            inclusive: true,
            message: errorUtil.toString(message),
        });
    }
    nonnegative(message) {
        return this._addCheck({
            kind: "min",
            value: BigInt(0),
            inclusive: true,
            message: errorUtil.toString(message),
        });
    }
    multipleOf(value, message) {
        return this._addCheck({
            kind: "multipleOf",
            value,
            message: errorUtil.toString(message),
        });
    }
    get minValue() {
        let min = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "min") {
                if (min === null || ch.value > min)
                    min = ch.value;
            }
        }
        return min;
    }
    get maxValue() {
        let max = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "max") {
                if (max === null || ch.value < max)
                    max = ch.value;
            }
        }
        return max;
    }
}
ZodBigInt.create = (params) => {
    return new ZodBigInt({
        checks: [],
        typeName: ZodFirstPartyTypeKind.ZodBigInt,
        coerce: params?.coerce ?? false,
        ...processCreateParams(params),
    });
};
class ZodBoolean extends ZodType {
    _parse(input) {
        if (this._def.coerce) {
            input.data = Boolean(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.boolean) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.boolean,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        return OK(input.data);
    }
}
ZodBoolean.create = (params) => {
    return new ZodBoolean({
        typeName: ZodFirstPartyTypeKind.ZodBoolean,
        coerce: params?.coerce || false,
        ...processCreateParams(params),
    });
};
class ZodDate extends ZodType {
    _parse(input) {
        if (this._def.coerce) {
            input.data = new Date(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.date) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.date,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        if (Number.isNaN(input.data.getTime())) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_date,
            });
            return INVALID;
        }
        const status = new ParseStatus();
        let ctx = undefined;
        for (const check of this._def.checks) {
            if (check.kind === "min") {
                if (input.data.getTime() < check.value) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_small,
                        message: check.message,
                        inclusive: true,
                        exact: false,
                        minimum: check.value,
                        type: "date",
                    });
                    status.dirty();
                }
            }
            else if (check.kind === "max") {
                if (input.data.getTime() > check.value) {
                    ctx = this._getOrReturnCtx(input, ctx);
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.too_big,
                        message: check.message,
                        inclusive: true,
                        exact: false,
                        maximum: check.value,
                        type: "date",
                    });
                    status.dirty();
                }
            }
            else {
                util.assertNever(check);
            }
        }
        return {
            status: status.value,
            value: new Date(input.data.getTime()),
        };
    }
    _addCheck(check) {
        return new ZodDate({
            ...this._def,
            checks: [...this._def.checks, check],
        });
    }
    min(minDate, message) {
        return this._addCheck({
            kind: "min",
            value: minDate.getTime(),
            message: errorUtil.toString(message),
        });
    }
    max(maxDate, message) {
        return this._addCheck({
            kind: "max",
            value: maxDate.getTime(),
            message: errorUtil.toString(message),
        });
    }
    get minDate() {
        let min = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "min") {
                if (min === null || ch.value > min)
                    min = ch.value;
            }
        }
        return min != null ? new Date(min) : null;
    }
    get maxDate() {
        let max = null;
        for (const ch of this._def.checks) {
            if (ch.kind === "max") {
                if (max === null || ch.value < max)
                    max = ch.value;
            }
        }
        return max != null ? new Date(max) : null;
    }
}
ZodDate.create = (params) => {
    return new ZodDate({
        checks: [],
        coerce: params?.coerce || false,
        typeName: ZodFirstPartyTypeKind.ZodDate,
        ...processCreateParams(params),
    });
};
class ZodSymbol extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.symbol) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.symbol,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        return OK(input.data);
    }
}
ZodSymbol.create = (params) => {
    return new ZodSymbol({
        typeName: ZodFirstPartyTypeKind.ZodSymbol,
        ...processCreateParams(params),
    });
};
class ZodUndefined extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.undefined) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.undefined,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        return OK(input.data);
    }
}
ZodUndefined.create = (params) => {
    return new ZodUndefined({
        typeName: ZodFirstPartyTypeKind.ZodUndefined,
        ...processCreateParams(params),
    });
};
class ZodNull extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.null) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.null,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        return OK(input.data);
    }
}
ZodNull.create = (params) => {
    return new ZodNull({
        typeName: ZodFirstPartyTypeKind.ZodNull,
        ...processCreateParams(params),
    });
};
class ZodAny extends ZodType {
    constructor() {
        super(...arguments);
        // to prevent instances of other classes from extending ZodAny. this causes issues with catchall in ZodObject.
        this._any = true;
    }
    _parse(input) {
        return OK(input.data);
    }
}
ZodAny.create = (params) => {
    return new ZodAny({
        typeName: ZodFirstPartyTypeKind.ZodAny,
        ...processCreateParams(params),
    });
};
class ZodUnknown extends ZodType {
    constructor() {
        super(...arguments);
        // required
        this._unknown = true;
    }
    _parse(input) {
        return OK(input.data);
    }
}
ZodUnknown.create = (params) => {
    return new ZodUnknown({
        typeName: ZodFirstPartyTypeKind.ZodUnknown,
        ...processCreateParams(params),
    });
};
class ZodNever extends ZodType {
    _parse(input) {
        const ctx = this._getOrReturnCtx(input);
        addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.never,
            received: ctx.parsedType,
        });
        return INVALID;
    }
}
ZodNever.create = (params) => {
    return new ZodNever({
        typeName: ZodFirstPartyTypeKind.ZodNever,
        ...processCreateParams(params),
    });
};
class ZodVoid extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.undefined) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.void,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        return OK(input.data);
    }
}
ZodVoid.create = (params) => {
    return new ZodVoid({
        typeName: ZodFirstPartyTypeKind.ZodVoid,
        ...processCreateParams(params),
    });
};
class ZodArray extends ZodType {
    _parse(input) {
        const { ctx, status } = this._processInputParams(input);
        const def = this._def;
        if (ctx.parsedType !== ZodParsedType.array) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.array,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        if (def.exactLength !== null) {
            const tooBig = ctx.data.length > def.exactLength.value;
            const tooSmall = ctx.data.length < def.exactLength.value;
            if (tooBig || tooSmall) {
                addIssueToContext(ctx, {
                    code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
                    minimum: (tooSmall ? def.exactLength.value : undefined),
                    maximum: (tooBig ? def.exactLength.value : undefined),
                    type: "array",
                    inclusive: true,
                    exact: true,
                    message: def.exactLength.message,
                });
                if (tooBig) return INVALID;
                status.dirty();
            }
        }
        if (def.minLength !== null) {
            if (ctx.data.length < def.minLength.value) {
                addIssueToContext(ctx, {
                    code: ZodIssueCode.too_small,
                    minimum: def.minLength.value,
                    type: "array",
                    inclusive: true,
                    exact: false,
                    message: def.minLength.message,
                });
                status.dirty();
            }
        }
        if (def.maxLength !== null) {
            if (ctx.data.length > def.maxLength.value) {
                addIssueToContext(ctx, {
                    code: ZodIssueCode.too_big,
                    maximum: def.maxLength.value,
                    type: "array",
                    inclusive: true,
                    exact: false,
                    message: def.maxLength.message,
                });
                return INVALID;
            }
        }
        if (ctx.common.async) {
            return Promise.all([...ctx.data].map((item, i) => {
                return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
            })).then((result) => {
                return ParseStatus.mergeArray(status, result);
            });
        }
        const result = [...ctx.data].map((item, i) => {
            return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
        });
        return ParseStatus.mergeArray(status, result);
    }
    get element() {
        return this._def.type;
    }
    min(minLength, message) {
        return new ZodArray({
            ...this._def,
            minLength: { value: minLength, message: errorUtil.toString(message) },
        });
    }
    max(maxLength, message) {
        return new ZodArray({
            ...this._def,
            maxLength: { value: maxLength, message: errorUtil.toString(message) },
        });
    }
    length(len, message) {
        return new ZodArray({
            ...this._def,
            exactLength: { value: len, message: errorUtil.toString(message) },
        });
    }
    nonempty(message) {
        return this.min(1, message);
    }
}
ZodArray.create = (schema, params) => {
    return new ZodArray({
        type: schema,
        minLength: null,
        maxLength: null,
        exactLength: null,
        typeName: ZodFirstPartyTypeKind.ZodArray,
        ...processCreateParams(params),
    });
};
function deepPartialify(schema) {
    if (schema instanceof ZodObject) {
        const newShape = {};
        for (const key in schema.shape) {
            const fieldSchema = schema.shape[key];
            newShape[key] = ZodOptional.create(deepPartialify(fieldSchema));
        }
        return new ZodObject({
            ...schema._def,
            shape: () => newShape,
        });
    }
    else if (schema instanceof ZodArray) {
        return new ZodArray({
            ...schema._def,
            type: deepPartialify(schema.element),
        });
    }
    else if (schema instanceof ZodOptional) {
        return ZodOptional.create(deepPartialify(schema.unwrap()));
    }
    else if (schema instanceof ZodNullable) {
        return ZodNullable.create(deepPartialify(schema.unwrap()));
    }
    else if (schema instanceof ZodTuple) {
        return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
    }
    else {
        return schema;
    }
}
class ZodObject extends ZodType {
    constructor() {
        super(...arguments);
        this._cached = null;
        /**
         * @deprecated In most cases, this is no longer needed - unknown properties are now silently stripped.
         * If you want to pass through unknown properties, use `.passthrough()` instead.
         */
        this.nonstrict = this.passthrough;
        // extend<
        //   Augmentation extends ZodRawShape,
        //   NewOutput extends util.flatten<{
        //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
        //       ? Augmentation[k]["_output"]
        //       : k extends keyof Output
        //       ? Output[k]
        //       : never;
        //   }>,
        //   NewInput extends util.flatten<{
        //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
        //       ? Augmentation[k]["_input"]
        //       : k extends keyof Input
        //       ? Input[k]
        //       : never;
        //   }>
        // >(
        //   augmentation: Augmentation
        // ): ZodObject<
        //   extendShape<T, Augmentation>,
        //   UnknownKeys,
        //   Catchall,
        //   NewOutput,
        //   NewInput
        // > {
        //   return new ZodObject({
        //     ...this._def,
        //     shape: () => ({
        //       ...this._def.shape(),
        //       ...augmentation,
        //     }),
        //   }) as any;
        // }
        /**
         * @deprecated Use `.extend` instead
         *  */
        this.augment = this.extend;
    }
    _getCached() {
        if (this._cached !== null)
            return this._cached;
        const shape = this._def.shape();
        const keys = util.objectKeys(shape);
        this._cached = { shape, keys };
        return this._cached;
    }
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.object) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.object,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const { status, ctx } = this._processInputParams(input);
        const { shape, keys: shapeKeys } = this._getCached();
        const extraKeys = [];
        if (!(this._def.catchall instanceof ZodNever && this._def.unknownKeys === "strip")) {
            for (const key in ctx.data) {
                if (!shapeKeys.includes(key)) {
                    extraKeys.push(key);
                }
            }
        }
        const pairs = [];
        for (const key of shapeKeys) {
            const keyValidator = shape[key];
            const value = ctx.data[key];
            pairs.push({
                key: { status: "valid", value: key },
                value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key)),
                alwaysSet: key in ctx.data,
            });
        }
        if (this._def.catchall instanceof ZodNever) {
            const unknownKeys = this._def.unknownKeys;
            if (unknownKeys === "passthrough") {
                for (const key of extraKeys) {
                    pairs.push({
                        key: { status: "valid", value: key },
                        value: { status: "valid", value: ctx.data[key] },
                    });
                }
            }
            else if (unknownKeys === "strict") {
                if (extraKeys.length > 0) {
                    addIssueToContext(ctx, {
                        code: ZodIssueCode.unrecognized_keys,
                        keys: extraKeys,
                    });
                    status.dirty();
                }
            }
            else if (unknownKeys === "strip") ;
            else {
                throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
            }
        }
        else {
            // run catchall validation
            const catchall = this._def.catchall;
            for (const key of extraKeys) {
                const value = ctx.data[key];
                pairs.push({
                    key: { status: "valid", value: key },
                    value: catchall._parse(new ParseInputLazyPath(ctx, value, ctx.path, key) //, ctx.child(key), value, getParsedType(value)
                    ),
                    alwaysSet: key in ctx.data,
                });
            }
        }
        if (ctx.common.async) {
            return Promise.resolve()
                .then(async () => {
                const syncPairs = [];
                for (const pair of pairs) {
                    const key = await pair.key;
                    const value = await pair.value;
                    syncPairs.push({
                        key,
                        value,
                        alwaysSet: pair.alwaysSet,
                    });
                }
                return syncPairs;
            })
                .then((syncPairs) => {
                return ParseStatus.mergeObjectSync(status, syncPairs);
            });
        }
        else {
            return ParseStatus.mergeObjectSync(status, pairs);
        }
    }
    get shape() {
        return this._def.shape();
    }
    strict(message) {
        errorUtil.errToObj;
        return new ZodObject({
            ...this._def,
            unknownKeys: "strict",
            ...(message !== undefined
                ? {
                    errorMap: (issue, ctx) => {
                        const defaultError = this._def.errorMap?.(issue, ctx).message ?? ctx.defaultError;
                        if (issue.code === "unrecognized_keys")
                            return {
                                message: errorUtil.errToObj(message).message ?? defaultError,
                            };
                        return {
                            message: defaultError,
                        };
                    },
                }
                : {}),
        });
    }
    strip() {
        return new ZodObject({
            ...this._def,
            unknownKeys: "strip",
        });
    }
    passthrough() {
        return new ZodObject({
            ...this._def,
            unknownKeys: "passthrough",
        });
    }
    // const AugmentFactory =
    //   <Def extends ZodObjectDef>(def: Def) =>
    //   <Augmentation extends ZodRawShape>(
    //     augmentation: Augmentation
    //   ): ZodObject<
    //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
    //     Def["unknownKeys"],
    //     Def["catchall"]
    //   > => {
    //     return new ZodObject({
    //       ...def,
    //       shape: () => ({
    //         ...def.shape(),
    //         ...augmentation,
    //       }),
    //     }) as any;
    //   };
    extend(augmentation) {
        return new ZodObject({
            ...this._def,
            shape: () => ({
                ...this._def.shape(),
                ...augmentation,
            }),
        });
    }
    /**
     * Prior to zod@1.0.12 there was a bug in the
     * inferred type of merged objects. Please
     * upgrade if you are experiencing issues.
     */
    merge(merging) {
        const merged = new ZodObject({
            unknownKeys: merging._def.unknownKeys,
            catchall: merging._def.catchall,
            shape: () => ({
                ...this._def.shape(),
                ...merging._def.shape(),
            }),
            typeName: ZodFirstPartyTypeKind.ZodObject,
        });
        return merged;
    }
    // merge<
    //   Incoming extends AnyZodObject,
    //   Augmentation extends Incoming["shape"],
    //   NewOutput extends {
    //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
    //       ? Augmentation[k]["_output"]
    //       : k extends keyof Output
    //       ? Output[k]
    //       : never;
    //   },
    //   NewInput extends {
    //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
    //       ? Augmentation[k]["_input"]
    //       : k extends keyof Input
    //       ? Input[k]
    //       : never;
    //   }
    // >(
    //   merging: Incoming
    // ): ZodObject<
    //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
    //   Incoming["_def"]["unknownKeys"],
    //   Incoming["_def"]["catchall"],
    //   NewOutput,
    //   NewInput
    // > {
    //   const merged: any = new ZodObject({
    //     unknownKeys: merging._def.unknownKeys,
    //     catchall: merging._def.catchall,
    //     shape: () =>
    //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
    //     typeName: ZodFirstPartyTypeKind.ZodObject,
    //   }) as any;
    //   return merged;
    // }
    setKey(key, schema) {
        return this.augment({ [key]: schema });
    }
    // merge<Incoming extends AnyZodObject>(
    //   merging: Incoming
    // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
    // ZodObject<
    //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
    //   Incoming["_def"]["unknownKeys"],
    //   Incoming["_def"]["catchall"]
    // > {
    //   // const mergedShape = objectUtil.mergeShapes(
    //   //   this._def.shape(),
    //   //   merging._def.shape()
    //   // );
    //   const merged: any = new ZodObject({
    //     unknownKeys: merging._def.unknownKeys,
    //     catchall: merging._def.catchall,
    //     shape: () =>
    //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
    //     typeName: ZodFirstPartyTypeKind.ZodObject,
    //   }) as any;
    //   return merged;
    // }
    catchall(index) {
        return new ZodObject({
            ...this._def,
            catchall: index,
        });
    }
    pick(mask) {
        const shape = {};
        for (const key of util.objectKeys(mask)) {
            if (mask[key] && this.shape[key]) {
                shape[key] = this.shape[key];
            }
        }
        return new ZodObject({
            ...this._def,
            shape: () => shape,
        });
    }
    omit(mask) {
        const shape = {};
        for (const key of util.objectKeys(this.shape)) {
            if (!mask[key]) {
                shape[key] = this.shape[key];
            }
        }
        return new ZodObject({
            ...this._def,
            shape: () => shape,
        });
    }
    /**
     * @deprecated
     */
    deepPartial() {
        return deepPartialify(this);
    }
    partial(mask) {
        const newShape = {};
        for (const key of util.objectKeys(this.shape)) {
            const fieldSchema = this.shape[key];
            if (mask && !mask[key]) {
                newShape[key] = fieldSchema;
            }
            else {
                newShape[key] = fieldSchema.optional();
            }
        }
        return new ZodObject({
            ...this._def,
            shape: () => newShape,
        });
    }
    required(mask) {
        const newShape = {};
        for (const key of util.objectKeys(this.shape)) {
            if (mask && !mask[key]) {
                newShape[key] = this.shape[key];
            }
            else {
                const fieldSchema = this.shape[key];
                let newField = fieldSchema;
                while (newField instanceof ZodOptional) {
                    newField = newField._def.innerType;
                }
                newShape[key] = newField;
            }
        }
        return new ZodObject({
            ...this._def,
            shape: () => newShape,
        });
    }
    keyof() {
        return createZodEnum(util.objectKeys(this.shape));
    }
}
ZodObject.create = (shape, params) => {
    return new ZodObject({
        shape: () => shape,
        unknownKeys: "strip",
        catchall: ZodNever.create(),
        typeName: ZodFirstPartyTypeKind.ZodObject,
        ...processCreateParams(params),
    });
};
ZodObject.strictCreate = (shape, params) => {
    return new ZodObject({
        shape: () => shape,
        unknownKeys: "strict",
        catchall: ZodNever.create(),
        typeName: ZodFirstPartyTypeKind.ZodObject,
        ...processCreateParams(params),
    });
};
ZodObject.lazycreate = (shape, params) => {
    return new ZodObject({
        shape,
        unknownKeys: "strip",
        catchall: ZodNever.create(),
        typeName: ZodFirstPartyTypeKind.ZodObject,
        ...processCreateParams(params),
    });
};
class ZodUnion extends ZodType {
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        const options = this._def.options;
        function handleResults(results) {
            // return first issue-free validation if it exists
            for (const result of results) {
                if (result.result.status === "valid") {
                    return result.result;
                }
            }
            for (const result of results) {
                if (result.result.status === "dirty") {
                    // add issues from dirty option
                    ctx.common.issues.push(...result.ctx.common.issues);
                    return result.result;
                }
            }
            // return invalid
            const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues));
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_union,
                unionErrors,
            });
            return INVALID;
        }
        if (ctx.common.async) {
            return Promise.all(options.map(async (option) => {
                const childCtx = {
                    ...ctx,
                    common: {
                        ...ctx.common,
                        issues: [],
                    },
                    parent: null,
                };
                return {
                    result: await option._parseAsync({
                        data: ctx.data,
                        path: ctx.path,
                        parent: childCtx,
                    }),
                    ctx: childCtx,
                };
            })).then(handleResults);
        }
        else {
            let dirty = undefined;
            const issues = [];
            for (const option of options) {
                const childCtx = {
                    ...ctx,
                    common: {
                        ...ctx.common,
                        issues: [],
                    },
                    parent: null,
                };
                const result = option._parseSync({
                    data: ctx.data,
                    path: ctx.path,
                    parent: childCtx,
                });
                if (result.status === "valid") {
                    return result;
                }
                else if (result.status === "dirty" && !dirty) {
                    dirty = { result, ctx: childCtx };
                }
                if (childCtx.common.issues.length) {
                    issues.push(childCtx.common.issues);
                }
            }
            if (dirty) {
                ctx.common.issues.push(...dirty.ctx.common.issues);
                return dirty.result;
            }
            const unionErrors = issues.map((issues) => new ZodError(issues));
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_union,
                unionErrors,
            });
            return INVALID;
        }
    }
    get options() {
        return this._def.options;
    }
}
ZodUnion.create = (types, params) => {
    return new ZodUnion({
        options: types,
        typeName: ZodFirstPartyTypeKind.ZodUnion,
        ...processCreateParams(params),
    });
};
/////////////////////////////////////////////////////
/////////////////////////////////////////////////////
//////////                                 //////////
//////////      ZodDiscriminatedUnion      //////////
//////////                                 //////////
/////////////////////////////////////////////////////
/////////////////////////////////////////////////////
const getDiscriminator = (type) => {
    if (type instanceof ZodLazy) {
        return getDiscriminator(type.schema);
    }
    else if (type instanceof ZodEffects) {
        return getDiscriminator(type.innerType());
    }
    else if (type instanceof ZodLiteral) {
        return [type.value];
    }
    else if (type instanceof ZodEnum) {
        return type.options;
    }
    else if (type instanceof ZodNativeEnum) {
        // eslint-disable-next-line ban/ban
        return util.objectValues(type.enum);
    }
    else if (type instanceof ZodDefault) {
        return getDiscriminator(type._def.innerType);
    }
    else if (type instanceof ZodUndefined) {
        return [undefined];
    }
    else if (type instanceof ZodNull) {
        return [null];
    }
    else if (type instanceof ZodOptional) {
        return [undefined, ...getDiscriminator(type.unwrap())];
    }
    else if (type instanceof ZodNullable) {
        return [null, ...getDiscriminator(type.unwrap())];
    }
    else if (type instanceof ZodBranded) {
        return getDiscriminator(type.unwrap());
    }
    else if (type instanceof ZodReadonly) {
        return getDiscriminator(type.unwrap());
    }
    else if (type instanceof ZodCatch) {
        return getDiscriminator(type._def.innerType);
    }
    else {
        return [];
    }
};
class ZodDiscriminatedUnion extends ZodType {
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.object) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.object,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const discriminator = this.discriminator;
        const discriminatorValue = ctx.data[discriminator];
        const option = this.optionsMap.get(discriminatorValue);
        if (!option) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_union_discriminator,
                options: Array.from(this.optionsMap.keys()),
                path: [discriminator],
            });
            return INVALID;
        }
        if (ctx.common.async) {
            return option._parseAsync({
                data: ctx.data,
                path: ctx.path,
                parent: ctx,
            });
        }
        else {
            return option._parseSync({
                data: ctx.data,
                path: ctx.path,
                parent: ctx,
            });
        }
    }
    get discriminator() {
        return this._def.discriminator;
    }
    get options() {
        return this._def.options;
    }
    get optionsMap() {
        return this._def.optionsMap;
    }
    /**
     * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
     * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
     * have a different value for each object in the union.
     * @param discriminator the name of the discriminator property
     * @param types an array of object schemas
     * @param params
     */
    static create(discriminator, options, params) {
        // Get all the valid discriminator values
        const optionsMap = new Map();
        // try {
        for (const type of options) {
            const discriminatorValues = getDiscriminator(type.shape[discriminator]);
            if (!discriminatorValues.length) {
                throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
            }
            for (const value of discriminatorValues) {
                if (optionsMap.has(value)) {
                    throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
                }
                optionsMap.set(value, type);
            }
        }
        return new ZodDiscriminatedUnion({
            typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
            discriminator,
            options,
            optionsMap,
            ...processCreateParams(params),
        });
    }
}
function mergeValues(a, b) {
    const aType = getParsedType(a);
    const bType = getParsedType(b);
    if (a === b) {
        return { valid: true, data: a };
    }
    else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
        const bKeys = util.objectKeys(b);
        const sharedKeys = util.objectKeys(a).filter((key) => bKeys.indexOf(key) !== -1);
        const newObj = { ...a, ...b };
        for (const key of sharedKeys) {
            const sharedValue = mergeValues(a[key], b[key]);
            if (!sharedValue.valid) {
                return { valid: false };
            }
            newObj[key] = sharedValue.data;
        }
        return { valid: true, data: newObj };
    }
    else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
        if (a.length !== b.length) {
            return { valid: false };
        }
        const newArray = [];
        for (let index = 0; index < a.length; index++) {
            const itemA = a[index];
            const itemB = b[index];
            const sharedValue = mergeValues(itemA, itemB);
            if (!sharedValue.valid) {
                return { valid: false };
            }
            newArray.push(sharedValue.data);
        }
        return { valid: true, data: newArray };
    }
    else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
        return { valid: true, data: a };
    }
    else {
        return { valid: false };
    }
}
class ZodIntersection extends ZodType {
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        const handleParsed = (parsedLeft, parsedRight) => {
            if (isAborted(parsedLeft) || isAborted(parsedRight)) {
                return INVALID;
            }
            const merged = mergeValues(parsedLeft.value, parsedRight.value);
            if (!merged.valid) {
                addIssueToContext(ctx, {
                    code: ZodIssueCode.invalid_intersection_types,
                });
                return INVALID;
            }
            if (isDirty(parsedLeft) || isDirty(parsedRight)) {
                status.dirty();
            }
            return { status: status.value, value: merged.data };
        };
        if (ctx.common.async) {
            return Promise.all([
                this._def.left._parseAsync({
                    data: ctx.data,
                    path: ctx.path,
                    parent: ctx,
                }),
                this._def.right._parseAsync({
                    data: ctx.data,
                    path: ctx.path,
                    parent: ctx,
                }),
            ]).then(([left, right]) => handleParsed(left, right));
        }
        else {
            return handleParsed(this._def.left._parseSync({
                data: ctx.data,
                path: ctx.path,
                parent: ctx,
            }), this._def.right._parseSync({
                data: ctx.data,
                path: ctx.path,
                parent: ctx,
            }));
        }
    }
}
ZodIntersection.create = (left, right, params) => {
    return new ZodIntersection({
        left: left,
        right: right,
        typeName: ZodFirstPartyTypeKind.ZodIntersection,
        ...processCreateParams(params),
    });
};
// type ZodTupleItems = [ZodTypeAny, ...ZodTypeAny[]];
class ZodTuple extends ZodType {
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.array) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.array,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        if (ctx.data.length < this._def.items.length) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.too_small,
                minimum: this._def.items.length,
                inclusive: true,
                exact: false,
                type: "array",
            });
            return INVALID;
        }
        const rest = this._def.rest;
        if (!rest && ctx.data.length > this._def.items.length) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.too_big,
                maximum: this._def.items.length,
                inclusive: true,
                exact: false,
                type: "array",
            });
            status.dirty();
        }
        const items = [...ctx.data]
            .map((item, itemIndex) => {
            const schema = this._def.items[itemIndex] || this._def.rest;
            if (!schema)
                return null;
            return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
        })
            .filter((x) => !!x); // filter nulls
        if (ctx.common.async) {
            return Promise.all(items).then((results) => {
                return ParseStatus.mergeArray(status, results);
            });
        }
        else {
            return ParseStatus.mergeArray(status, items);
        }
    }
    get items() {
        return this._def.items;
    }
    rest(rest) {
        return new ZodTuple({
            ...this._def,
            rest,
        });
    }
}
ZodTuple.create = (schemas, params) => {
    if (!Array.isArray(schemas)) {
        throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
    }
    return new ZodTuple({
        items: schemas,
        typeName: ZodFirstPartyTypeKind.ZodTuple,
        rest: null,
        ...processCreateParams(params),
    });
};
class ZodRecord extends ZodType {
    get keySchema() {
        return this._def.keyType;
    }
    get valueSchema() {
        return this._def.valueType;
    }
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.object) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.object,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const pairs = [];
        const keyType = this._def.keyType;
        const valueType = this._def.valueType;
        for (const key in ctx.data) {
            pairs.push({
                key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
                value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
                alwaysSet: key in ctx.data,
            });
        }
        if (ctx.common.async) {
            return ParseStatus.mergeObjectAsync(status, pairs);
        }
        else {
            return ParseStatus.mergeObjectSync(status, pairs);
        }
    }
    get element() {
        return this._def.valueType;
    }
    static create(first, second, third) {
        if (second instanceof ZodType) {
            return new ZodRecord({
                keyType: first,
                valueType: second,
                typeName: ZodFirstPartyTypeKind.ZodRecord,
                ...processCreateParams(third),
            });
        }
        return new ZodRecord({
            keyType: ZodString.create(),
            valueType: first,
            typeName: ZodFirstPartyTypeKind.ZodRecord,
            ...processCreateParams(second),
        });
    }
}
class ZodMap extends ZodType {
    get keySchema() {
        return this._def.keyType;
    }
    get valueSchema() {
        return this._def.valueType;
    }
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.map) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.map,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const keyType = this._def.keyType;
        const valueType = this._def.valueType;
        const pairs = [...ctx.data.entries()].map(([key, value], index) => {
            return {
                key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, "key"])),
                value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"])),
            };
        });
        if (ctx.common.async) {
            const finalMap = new Map();
            return Promise.resolve().then(async () => {
                for (const pair of pairs) {
                    const key = await pair.key;
                    const value = await pair.value;
                    if (key.status === "aborted" || value.status === "aborted") {
                        return INVALID;
                    }
                    if (key.status === "dirty" || value.status === "dirty") {
                        status.dirty();
                    }
                    finalMap.set(key.value, value.value);
                }
                return { status: status.value, value: finalMap };
            });
        }
        else {
            const finalMap = new Map();
            for (const pair of pairs) {
                const key = pair.key;
                const value = pair.value;
                if (key.status === "aborted" || value.status === "aborted") {
                    return INVALID;
                }
                if (key.status === "dirty" || value.status === "dirty") {
                    status.dirty();
                }
                finalMap.set(key.value, value.value);
            }
            return { status: status.value, value: finalMap };
        }
    }
}
ZodMap.create = (keyType, valueType, params) => {
    return new ZodMap({
        valueType,
        keyType,
        typeName: ZodFirstPartyTypeKind.ZodMap,
        ...processCreateParams(params),
    });
};
class ZodSet extends ZodType {
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.set) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.set,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const def = this._def;
        if (def.minSize !== null) {
            if (ctx.data.size < def.minSize.value) {
                addIssueToContext(ctx, {
                    code: ZodIssueCode.too_small,
                    minimum: def.minSize.value,
                    type: "set",
                    inclusive: true,
                    exact: false,
                    message: def.minSize.message,
                });
                status.dirty();
            }
        }
        if (def.maxSize !== null) {
            if (ctx.data.size > def.maxSize.value) {
                addIssueToContext(ctx, {
                    code: ZodIssueCode.too_big,
                    maximum: def.maxSize.value,
                    type: "set",
                    inclusive: true,
                    exact: false,
                    message: def.maxSize.message,
                });
                return INVALID;
            }
        }
        const valueType = this._def.valueType;
        function finalizeSet(elements) {
            const parsedSet = new Set();
            for (const element of elements) {
                if (element.status === "aborted")
                    return INVALID;
                if (element.status === "dirty")
                    status.dirty();
                parsedSet.add(element.value);
            }
            return { status: status.value, value: parsedSet };
        }
        const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
        if (ctx.common.async) {
            return Promise.all(elements).then((elements) => finalizeSet(elements));
        }
        else {
            return finalizeSet(elements);
        }
    }
    min(minSize, message) {
        return new ZodSet({
            ...this._def,
            minSize: { value: minSize, message: errorUtil.toString(message) },
        });
    }
    max(maxSize, message) {
        return new ZodSet({
            ...this._def,
            maxSize: { value: maxSize, message: errorUtil.toString(message) },
        });
    }
    size(size, message) {
        return this.min(size, message).max(size, message);
    }
    nonempty(message) {
        return this.min(1, message);
    }
}
ZodSet.create = (valueType, params) => {
    return new ZodSet({
        valueType,
        minSize: null,
        maxSize: null,
        typeName: ZodFirstPartyTypeKind.ZodSet,
        ...processCreateParams(params),
    });
};
class ZodLazy extends ZodType {
    get schema() {
        return this._def.getter();
    }
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        const lazySchema = this._def.getter();
        return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
    }
}
ZodLazy.create = (getter, params) => {
    return new ZodLazy({
        getter: getter,
        typeName: ZodFirstPartyTypeKind.ZodLazy,
        ...processCreateParams(params),
    });
};
class ZodLiteral extends ZodType {
    _parse(input) {
        if (input.data !== this._def.value) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                received: ctx.data,
                code: ZodIssueCode.invalid_literal,
                expected: this._def.value,
            });
            return INVALID;
        }
        return { status: "valid", value: input.data };
    }
    get value() {
        return this._def.value;
    }
}
ZodLiteral.create = (value, params) => {
    return new ZodLiteral({
        value: value,
        typeName: ZodFirstPartyTypeKind.ZodLiteral,
        ...processCreateParams(params),
    });
};
function createZodEnum(values, params) {
    return new ZodEnum({
        values,
        typeName: ZodFirstPartyTypeKind.ZodEnum,
        ...processCreateParams(params),
    });
}
class ZodEnum extends ZodType {
    _parse(input) {
        if (typeof input.data !== "string") {
            const ctx = this._getOrReturnCtx(input);
            const expectedValues = this._def.values;
            addIssueToContext(ctx, {
                expected: util.joinValues(expectedValues),
                received: ctx.parsedType,
                code: ZodIssueCode.invalid_type,
            });
            return INVALID;
        }
        if (!this._cache) {
            this._cache = new Set(this._def.values);
        }
        if (!this._cache.has(input.data)) {
            const ctx = this._getOrReturnCtx(input);
            const expectedValues = this._def.values;
            addIssueToContext(ctx, {
                received: ctx.data,
                code: ZodIssueCode.invalid_enum_value,
                options: expectedValues,
            });
            return INVALID;
        }
        return OK(input.data);
    }
    get options() {
        return this._def.values;
    }
    get enum() {
        const enumValues = {};
        for (const val of this._def.values) {
            enumValues[val] = val;
        }
        return enumValues;
    }
    get Values() {
        const enumValues = {};
        for (const val of this._def.values) {
            enumValues[val] = val;
        }
        return enumValues;
    }
    get Enum() {
        const enumValues = {};
        for (const val of this._def.values) {
            enumValues[val] = val;
        }
        return enumValues;
    }
    extract(values, newDef = this._def) {
        return ZodEnum.create(values, {
            ...this._def,
            ...newDef,
        });
    }
    exclude(values, newDef = this._def) {
        return ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
            ...this._def,
            ...newDef,
        });
    }
}
ZodEnum.create = createZodEnum;
class ZodNativeEnum extends ZodType {
    _parse(input) {
        const nativeEnumValues = util.getValidEnumValues(this._def.values);
        const ctx = this._getOrReturnCtx(input);
        if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
            const expectedValues = util.objectValues(nativeEnumValues);
            addIssueToContext(ctx, {
                expected: util.joinValues(expectedValues),
                received: ctx.parsedType,
                code: ZodIssueCode.invalid_type,
            });
            return INVALID;
        }
        if (!this._cache) {
            this._cache = new Set(util.getValidEnumValues(this._def.values));
        }
        if (!this._cache.has(input.data)) {
            const expectedValues = util.objectValues(nativeEnumValues);
            addIssueToContext(ctx, {
                received: ctx.data,
                code: ZodIssueCode.invalid_enum_value,
                options: expectedValues,
            });
            return INVALID;
        }
        return OK(input.data);
    }
    get enum() {
        return this._def.values;
    }
}
ZodNativeEnum.create = (values, params) => {
    return new ZodNativeEnum({
        values: values,
        typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
        ...processCreateParams(params),
    });
};
class ZodPromise extends ZodType {
    unwrap() {
        return this._def.type;
    }
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.promise,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
        return OK(promisified.then((data) => {
            return this._def.type.parseAsync(data, {
                path: ctx.path,
                errorMap: ctx.common.contextualErrorMap,
            });
        }));
    }
}
ZodPromise.create = (schema, params) => {
    return new ZodPromise({
        type: schema,
        typeName: ZodFirstPartyTypeKind.ZodPromise,
        ...processCreateParams(params),
    });
};
class ZodEffects extends ZodType {
    innerType() {
        return this._def.schema;
    }
    sourceType() {
        return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects
            ? this._def.schema.sourceType()
            : this._def.schema;
    }
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        const effect = this._def.effect || null;
        const checkCtx = {
            addIssue: (arg) => {
                addIssueToContext(ctx, arg);
                if (arg.fatal) {
                    status.abort();
                }
                else {
                    status.dirty();
                }
            },
            get path() {
                return ctx.path;
            },
        };
        checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
        if (effect.type === "preprocess") {
            const processed = effect.transform(ctx.data, checkCtx);
            if (ctx.common.async) {
                return Promise.resolve(processed).then(async (processed) => {
                    if (status.value === "aborted")
                        return INVALID;
                    const result = await this._def.schema._parseAsync({
                        data: processed,
                        path: ctx.path,
                        parent: ctx,
                    });
                    if (result.status === "aborted")
                        return INVALID;
                    if (result.status === "dirty")
                        return DIRTY(result.value);
                    if (status.value === "dirty")
                        return DIRTY(result.value);
                    return result;
                });
            }
            else {
                if (status.value === "aborted")
                    return INVALID;
                const result = this._def.schema._parseSync({
                    data: processed,
                    path: ctx.path,
                    parent: ctx,
                });
                if (result.status === "aborted")
                    return INVALID;
                if (result.status === "dirty")
                    return DIRTY(result.value);
                if (status.value === "dirty")
                    return DIRTY(result.value);
                return result;
            }
        }
        if (effect.type === "refinement") {
            const executeRefinement = (acc) => {
                const result = effect.refinement(acc, checkCtx);
                if (ctx.common.async) {
                    return Promise.resolve(result);
                }
                if (result instanceof Promise) {
                    throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
                }
                return acc;
            };
            if (ctx.common.async === false) {
                const inner = this._def.schema._parseSync({
                    data: ctx.data,
                    path: ctx.path,
                    parent: ctx,
                });
                if (inner.status === "aborted")
                    return INVALID;
                if (inner.status === "dirty")
                    status.dirty();
                // return value is ignored
                executeRefinement(inner.value);
                return { status: status.value, value: inner.value };
            }
            else {
                return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
                    if (inner.status === "aborted")
                        return INVALID;
                    if (inner.status === "dirty")
                        status.dirty();
                    return executeRefinement(inner.value).then(() => {
                        return { status: status.value, value: inner.value };
                    });
                });
            }
        }
        if (effect.type === "transform") {
            if (ctx.common.async === false) {
                const base = this._def.schema._parseSync({
                    data: ctx.data,
                    path: ctx.path,
                    parent: ctx,
                });
                if (!isValid(base))
                    return INVALID;
                const result = effect.transform(base.value, checkCtx);
                if (result instanceof Promise) {
                    throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
                }
                return { status: status.value, value: result };
            }
            else {
                return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
                    if (!isValid(base))
                        return INVALID;
                    return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({
                        status: status.value,
                        value: result,
                    }));
                });
            }
        }
        util.assertNever(effect);
    }
}
ZodEffects.create = (schema, effect, params) => {
    return new ZodEffects({
        schema,
        typeName: ZodFirstPartyTypeKind.ZodEffects,
        effect,
        ...processCreateParams(params),
    });
};
ZodEffects.createWithPreprocess = (preprocess, schema, params) => {
    return new ZodEffects({
        schema,
        effect: { type: "preprocess", transform: preprocess },
        typeName: ZodFirstPartyTypeKind.ZodEffects,
        ...processCreateParams(params),
    });
};
class ZodOptional extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType === ZodParsedType.undefined) {
            return OK(undefined);
        }
        return this._def.innerType._parse(input);
    }
    unwrap() {
        return this._def.innerType;
    }
}
ZodOptional.create = (type, params) => {
    return new ZodOptional({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodOptional,
        ...processCreateParams(params),
    });
};
class ZodNullable extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType === ZodParsedType.null) {
            return OK(null);
        }
        return this._def.innerType._parse(input);
    }
    unwrap() {
        return this._def.innerType;
    }
}
ZodNullable.create = (type, params) => {
    return new ZodNullable({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodNullable,
        ...processCreateParams(params),
    });
};
class ZodDefault extends ZodType {
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        let data = ctx.data;
        if (ctx.parsedType === ZodParsedType.undefined) {
            data = this._def.defaultValue();
        }
        return this._def.innerType._parse({
            data,
            path: ctx.path,
            parent: ctx,
        });
    }
    removeDefault() {
        return this._def.innerType;
    }
}
ZodDefault.create = (type, params) => {
    return new ZodDefault({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodDefault,
        defaultValue: typeof params.default === "function" ? params.default : () => params.default,
        ...processCreateParams(params),
    });
};
class ZodCatch extends ZodType {
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        // newCtx is used to not collect issues from inner types in ctx
        const newCtx = {
            ...ctx,
            common: {
                ...ctx.common,
                issues: [],
            },
        };
        const result = this._def.innerType._parse({
            data: newCtx.data,
            path: newCtx.path,
            parent: {
                ...newCtx,
            },
        });
        if (isAsync(result)) {
            return result.then((result) => {
                return {
                    status: "valid",
                    value: result.status === "valid"
                        ? result.value
                        : this._def.catchValue({
                            get error() {
                                return new ZodError(newCtx.common.issues);
                            },
                            input: newCtx.data,
                        }),
                };
            });
        }
        else {
            return {
                status: "valid",
                value: result.status === "valid"
                    ? result.value
                    : this._def.catchValue({
                        get error() {
                            return new ZodError(newCtx.common.issues);
                        },
                        input: newCtx.data,
                    }),
            };
        }
    }
    removeCatch() {
        return this._def.innerType;
    }
}
ZodCatch.create = (type, params) => {
    return new ZodCatch({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodCatch,
        catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
        ...processCreateParams(params),
    });
};
class ZodNaN extends ZodType {
    _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.nan) {
            const ctx = this._getOrReturnCtx(input);
            addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: ZodParsedType.nan,
                received: ctx.parsedType,
            });
            return INVALID;
        }
        return { status: "valid", value: input.data };
    }
}
ZodNaN.create = (params) => {
    return new ZodNaN({
        typeName: ZodFirstPartyTypeKind.ZodNaN,
        ...processCreateParams(params),
    });
};
class ZodBranded extends ZodType {
    _parse(input) {
        const { ctx } = this._processInputParams(input);
        const data = ctx.data;
        return this._def.type._parse({
            data,
            path: ctx.path,
            parent: ctx,
        });
    }
    unwrap() {
        return this._def.type;
    }
}
class ZodPipeline extends ZodType {
    _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.common.async) {
            const handleAsync = async () => {
                const inResult = await this._def.in._parseAsync({
                    data: ctx.data,
                    path: ctx.path,
                    parent: ctx,
                });
                if (inResult.status === "aborted")
                    return INVALID;
                if (inResult.status === "dirty") {
                    status.dirty();
                    return DIRTY(inResult.value);
                }
                else {
                    return this._def.out._parseAsync({
                        data: inResult.value,
                        path: ctx.path,
                        parent: ctx,
                    });
                }
            };
            return handleAsync();
        }
        else {
            const inResult = this._def.in._parseSync({
                data: ctx.data,
                path: ctx.path,
                parent: ctx,
            });
            if (inResult.status === "aborted")
                return INVALID;
            if (inResult.status === "dirty") {
                status.dirty();
                return {
                    status: "dirty",
                    value: inResult.value,
                };
            }
            else {
                return this._def.out._parseSync({
                    data: inResult.value,
                    path: ctx.path,
                    parent: ctx,
                });
            }
        }
    }
    static create(a, b) {
        return new ZodPipeline({
            in: a,
            out: b,
            typeName: ZodFirstPartyTypeKind.ZodPipeline,
        });
    }
}
class ZodReadonly extends ZodType {
    _parse(input) {
        const result = this._def.innerType._parse(input);
        const freeze = (data) => {
            if (isValid(data)) {
                data.value = Object.freeze(data.value);
            }
            return data;
        };
        return isAsync(result) ? result.then((data) => freeze(data)) : freeze(result);
    }
    unwrap() {
        return this._def.innerType;
    }
}
ZodReadonly.create = (type, params) => {
    return new ZodReadonly({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodReadonly,
        ...processCreateParams(params),
    });
};
var ZodFirstPartyTypeKind;
(function (ZodFirstPartyTypeKind) {
    ZodFirstPartyTypeKind["ZodString"] = "ZodString";
    ZodFirstPartyTypeKind["ZodNumber"] = "ZodNumber";
    ZodFirstPartyTypeKind["ZodNaN"] = "ZodNaN";
    ZodFirstPartyTypeKind["ZodBigInt"] = "ZodBigInt";
    ZodFirstPartyTypeKind["ZodBoolean"] = "ZodBoolean";
    ZodFirstPartyTypeKind["ZodDate"] = "ZodDate";
    ZodFirstPartyTypeKind["ZodSymbol"] = "ZodSymbol";
    ZodFirstPartyTypeKind["ZodUndefined"] = "ZodUndefined";
    ZodFirstPartyTypeKind["ZodNull"] = "ZodNull";
    ZodFirstPartyTypeKind["ZodAny"] = "ZodAny";
    ZodFirstPartyTypeKind["ZodUnknown"] = "ZodUnknown";
    ZodFirstPartyTypeKind["ZodNever"] = "ZodNever";
    ZodFirstPartyTypeKind["ZodVoid"] = "ZodVoid";
    ZodFirstPartyTypeKind["ZodArray"] = "ZodArray";
    ZodFirstPartyTypeKind["ZodObject"] = "ZodObject";
    ZodFirstPartyTypeKind["ZodUnion"] = "ZodUnion";
    ZodFirstPartyTypeKind["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
    ZodFirstPartyTypeKind["ZodIntersection"] = "ZodIntersection";
    ZodFirstPartyTypeKind["ZodTuple"] = "ZodTuple";
    ZodFirstPartyTypeKind["ZodRecord"] = "ZodRecord";
    ZodFirstPartyTypeKind["ZodMap"] = "ZodMap";
    ZodFirstPartyTypeKind["ZodSet"] = "ZodSet";
    ZodFirstPartyTypeKind["ZodFunction"] = "ZodFunction";
    ZodFirstPartyTypeKind["ZodLazy"] = "ZodLazy";
    ZodFirstPartyTypeKind["ZodLiteral"] = "ZodLiteral";
    ZodFirstPartyTypeKind["ZodEnum"] = "ZodEnum";
    ZodFirstPartyTypeKind["ZodEffects"] = "ZodEffects";
    ZodFirstPartyTypeKind["ZodNativeEnum"] = "ZodNativeEnum";
    ZodFirstPartyTypeKind["ZodOptional"] = "ZodOptional";
    ZodFirstPartyTypeKind["ZodNullable"] = "ZodNullable";
    ZodFirstPartyTypeKind["ZodDefault"] = "ZodDefault";
    ZodFirstPartyTypeKind["ZodCatch"] = "ZodCatch";
    ZodFirstPartyTypeKind["ZodPromise"] = "ZodPromise";
    ZodFirstPartyTypeKind["ZodBranded"] = "ZodBranded";
    ZodFirstPartyTypeKind["ZodPipeline"] = "ZodPipeline";
    ZodFirstPartyTypeKind["ZodReadonly"] = "ZodReadonly";
})(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
const stringType = ZodString.create;
const numberType = ZodNumber.create;
ZodBigInt.create;
const booleanType = ZodBoolean.create;
ZodDate.create;
const nullType = ZodNull.create;
const unknownType = ZodUnknown.create;
const neverType = ZodNever.create;
const arrayType = ZodArray.create;
const objectType = ZodObject.create;
const unionType = ZodUnion.create;
const discriminatedUnionType = ZodDiscriminatedUnion.create;
ZodIntersection.create;
ZodTuple.create;
const recordType = ZodRecord.create;
const literalType = ZodLiteral.create;
const enumType = ZodEnum.create;
ZodPromise.create;
ZodOptional.create;
ZodNullable.create;
const coerce = {
    string: ((arg) => ZodString.create({ ...arg, coerce: true })),
    number: ((arg) => ZodNumber.create({ ...arg, coerce: true })),
    boolean: ((arg) => ZodBoolean.create({
        ...arg,
        coerce: true,
    })),
    bigint: ((arg) => ZodBigInt.create({ ...arg, coerce: true })),
    date: ((arg) => ZodDate.create({ ...arg, coerce: true })),
};

function hasCurrentApproval(summary) {
  if (!summary) return false;
  return summary.ai.outcome === "no_issues_found" && summary.ai.freshness === "current" || summary.human.outcome === "approved" && summary.human.freshness === "current";
}

const humanReviewOutcome = enumType(["approved", "changes_requested"]);
const referenceMode = enumType(["either", "ai", "human"]);
const reviewSubjectKind = enumType(["translation", "source_wording"]);
const QUALITY_CONTRACT_CAPABILITY = "quality-contract-v2";
objectType({
  requestId: stringType().uuid(),
  translationId: stringType().uuid(),
  expectedTargetVersionId: stringType().uuid(),
  expectedSourceVersionId: stringType().uuid().nullable(),
  expectedHeadId: stringType().uuid().nullable(),
  expectedContextGeneration: numberType().int().nonnegative(),
  expectedContextHash: stringType().length(64),
  create: objectType({ keyId: stringType().uuid(), languageId: stringType().uuid() }).optional(),
  expectedConcernIds: arrayType(stringType().uuid()).max(50),
  outcome: humanReviewOutcome,
  note: stringType().trim().max(4e3).default(""),
  translation: stringType().max(32e3).optional(),
  acknowledgedConcernIds: arrayType(stringType().uuid()).max(50).default([]),
  sourceLanguageCode: stringType().max(32).default(""),
  subjectKind: reviewSubjectKind.default("translation")
}).strict();
objectType({
  requestId: stringType().uuid(),
  questionId: stringType().uuid(),
  text: stringType().trim().min(1).max(4e3),
  scope: enumType(["key_language", "project", "recheck"]),
  recheckResultId: stringType().uuid().optional(),
  keyId: stringType().uuid().nullable(),
  languageCode: stringType().max(32).nullable()
}).strict();
objectType({
  requestId: stringType().uuid(),
  reason: stringType().trim().max(2e3).default(""),
  translationIds: arrayType(stringType().uuid()).min(1).max(500),
  sourceLanguageCode: stringType().min(1).max(32).optional()
}).strict();
objectType({
  requestId: stringType().uuid(),
  sourceLanguageCode: stringType().min(1).max(32).optional(),
  action: enumType(["save_only", "request_review", "mark_stale"]),
  scope: enumType(["listed", "project"]).default("listed"),
  translationIds: arrayType(stringType().uuid()).max(500).default([]),
  keyIds: arrayType(stringType().uuid()).max(200).default([]),
  reviewKinds: arrayType(enumType(["ai", "human"])).min(1),
  reason: stringType().trim().max(2e3).default("")
}).strict();

const SCOPED_TRANSLATION_ESTIMATE_CAPABILITY = "scoped-translation-estimate-v1";
objectType({
  keys: arrayType(stringType().min(1)).default([]),
  namespaces: arrayType(stringType()).default([]),
  keyIds: arrayType(stringType().uuid()).default([]),
  languages: arrayType(stringType().min(1)).optional(),
  strategy: enumType(["missing", "not-approved", "replace"]),
  onlyExisting: booleanType(),
  localKeys: arrayType(objectType({ key: stringType(), namespace: stringType() })),
  emptyValueString: stringType().nullable().optional(),
  model: enumType(["production", "preview"]),
  primaryLanguage: stringType().min(1).optional(),
  referenceMode: referenceMode.optional(),
  allowUnapprovedSources: booleanType().optional()
}).strict();

function assertNever(x) {
  throw new Error(`Unexpected value: ${x}`);
}

function unwrap(value, message) {
  if (value === null || value === void 0) {
    throw new Error(message ?? "Unwrap failed: value is null or undefined");
  }
  return value;
}

const reported = discriminatedUnionType("source", [
  objectType({ source: literalType("unknown"), value: nullType() }).strict(),
  objectType({
    source: enumType(["cli_reported", "agent_reported"]),
    value: stringType().min(1).max(200)
  }).strict()
]);
const agentProvenance = objectType({
  version: literalType(1),
  tool: reported,
  toolVersion: reported,
  provider: reported,
  model: reported,
  modelAlias: reported,
  reasoningEffort: reported,
  thinkingMode: reported,
  thinkingBudget: numberType().int().nonnegative().nullable(),
  startedAt: stringType().datetime({ offset: true }).nullable(),
  finishedAt: stringType().datetime({ offset: true }).nullable()
}).strict();
const agentProvenanceDefaults = objectType({
  tool: stringType().min(1).max(200).optional(),
  toolVersion: stringType().min(1).max(200).optional(),
  provider: stringType().min(1).max(200).optional(),
  model: stringType().min(1).max(200).optional(),
  modelAlias: stringType().min(1).max(200).optional(),
  reasoningEffort: stringType().min(1).max(200).optional(),
  thinkingMode: stringType().min(1).max(200).optional(),
  thinkingBudget: numberType().int().nonnegative().nullable().optional()
}).strict();
const agentMetadataFile = objectType({
  defaults: agentProvenanceDefaults.optional(),
  batches: recordType(stringType().uuid(), agentProvenanceDefaults).optional()
}).strict();
const agentSelection = objectType({
  operation: enumType(["translation", "review"]),
  requestId: stringType().uuid(),
  keyIds: arrayType(stringType().uuid()).max(1e4).default([]),
  languages: arrayType(stringType().min(1).max(32)).min(1).max(100).optional(),
  source: stringType().min(1).max(32).optional(),
  replaceExisting: booleanType().default(false),
  sourceWording: booleanType().default(false),
  recheck: stringType().uuid().optional(),
  allowUnapprovedSources: booleanType().default(false),
  includeApproved: booleanType().default(false),
  batchSize: numberType().int().min(1).max(200).optional()
}).strict().superRefine((value, ctx) => {
  if (value.recheck) {
    if (value.operation !== "review")
      ctx.addIssue({
        code: ZodIssueCode.custom,
        path: ["recheck"],
        message: "--recheck is only supported for review operations."
      });
    if (value.sourceWording || value.replaceExisting || value.allowUnapprovedSources || value.includeApproved || value.keyIds.length > 0 || value.languages !== void 0 || value.source !== void 0)
      ctx.addIssue({
        code: ZodIssueCode.custom,
        path: ["recheck"],
        message: "Use --recheck alone for scope; it reuses the target and source language."
      });
    return;
  }
  if (value.operation === "translation" && value.sourceWording)
    ctx.addIssue({
      code: ZodIssueCode.custom,
      path: ["sourceWording"],
      message: "--source-wording is only supported for review operations."
    });
  if (value.operation === "review" && value.replaceExisting)
    ctx.addIssue({
      code: ZodIssueCode.custom,
      path: ["replaceExisting"],
      message: "--replace-existing is only supported for translation operations."
    });
  if (value.operation === "review" && value.allowUnapprovedSources)
    ctx.addIssue({
      code: ZodIssueCode.custom,
      path: ["allowUnapprovedSources"],
      message: "--allow-unapproved-sources is only supported for translation operations."
    });
  if (value.operation === "translation" && value.includeApproved)
    ctx.addIssue({
      code: ZodIssueCode.custom,
      path: ["includeApproved"],
      message: "--include-approved is only supported for review operations."
    });
  if (value.operation === "review" && value.sourceWording) {
    if (!value.source && !value.languages)
      ctx.addIssue({
        code: ZodIssueCode.custom,
        path: ["languages"],
        message: "Pass --source or --languages for source-wording review."
      });
    return;
  }
  if (!value.source)
    ctx.addIssue({
      code: ZodIssueCode.custom,
      path: ["source"],
      message: "Required unless --recheck is provided."
    });
  if (!value.languages?.length)
    ctx.addIssue({
      code: ZodIssueCode.custom,
      path: ["languages"],
      message: "Required unless --recheck is provided."
    });
}).transform(
  (value) => value.sourceWording && value.source && !value.languages ? { ...value, languages: [value.source] } : value
);
const agentResult = objectType({
  version: literalType(1),
  runId: stringType().uuid(),
  batchId: stringType().uuid(),
  inputHash: stringType().regex(/^[a-f0-9]{64}$/),
  cliVersion: stringType().min(1).max(100).optional(),
  provenance: agentProvenance,
  output: unknownType().refine((value) => value !== void 0, "Output is required")
}).strict();
const agentPackage = objectType({
  version: literalType(1),
  runId: stringType().uuid(),
  projectId: stringType().uuid(),
  operation: enumType(["translation", "review"]),
  instructions: stringType().optional(),
  skipped: arrayType(unknownType()),
  provenanceDefaults: agentProvenanceDefaults.optional(),
  batches: arrayType(
    objectType({
      batchId: stringType().uuid(),
      inputHash: stringType(),
      status: enumType(["imported", "awaiting_output", "stale"]).optional(),
      request: unknownType(),
      responseSchema: unknownType(),
      receipt: unknownType().nullable(),
      expected: arrayType(
        objectType({ id: stringType(), languages: arrayType(stringType()).optional() })
      )
    })
  )
});

function extractProvenanceDefaults(options) {
  const raw = {};
  if (options.tool !== void 0) raw.tool = options.tool;
  if (options.toolVersion !== void 0) raw.toolVersion = options.toolVersion;
  if (options.provider !== void 0) raw.provider = options.provider;
  if (options.model !== void 0) raw.model = options.model;
  if (options.modelAlias !== void 0) raw.modelAlias = options.modelAlias;
  if (options.reasoningEffort !== void 0)
    raw.reasoningEffort = options.reasoningEffort;
  if (options.thinkingMode !== void 0)
    raw.thinkingMode = options.thinkingMode;
  if (options.thinkingBudget !== void 0) {
    if (!/^\d+$/.test(options.thinkingBudget))
      throw new Error("--thinking-budget must be a non-negative integer.");
    raw.thinkingBudget = Number.parseInt(options.thinkingBudget, 10);
  }
  if (!Object.keys(raw).length) return void 0;
  return agentProvenanceDefaults.parse(raw);
}

const stringFields = [
  "tool",
  "toolVersion",
  "provider",
  "model",
  "modelAlias",
  "reasoningEffort",
  "thinkingMode"
];
function mergeAgentProvenance(reported, ...fallbacks) {
  const merged = { ...reported };
  for (const field of stringFields) {
    if (merged[field].source !== "unknown") continue;
    for (const fallback of fallbacks) {
      const value = fallback?.[field];
      if (value !== void 0) {
        merged[field] = { source: "cli_reported", value };
        break;
      }
    }
  }
  if (merged.thinkingBudget === null) {
    for (const fallback of fallbacks) {
      if (fallback?.thinkingBudget !== void 0 && fallback.thinkingBudget !== null) {
        merged.thinkingBudget = fallback.thinkingBudget;
        break;
      }
    }
  }
  return merged;
}

const defaultReviewModel = "gemini-4-argon";
const reviewModel = literalType(defaultReviewModel);

const reviewSelection = objectType({
  scope: enumType(["translation", "source_wording"]).optional(),
  jobId: stringType().uuid().optional(),
  keys: arrayType(stringType().min(1)).default([]),
  namespaces: arrayType(stringType()).default([]),
  keyIds: arrayType(stringType().uuid()).optional(),
  translationIds: arrayType(stringType().uuid()).optional(),
  languages: arrayType(stringType().min(1)).max(200).optional(),
  source: stringType().min(1).optional(),
  type: literalType("").default(""),
  model: reviewModel.default(defaultReviewModel),
  recheck: stringType().uuid().optional()
}).strict();
reviewSelection.extend({
  requestId: stringType().uuid(),
  maxCreditUnits: numberType().int().nonnegative()
});
const reviewFinding = objectType({
  id: stringType().min(1).max(100),
  category: enumType([
    "format",
    "meaning",
    "omission",
    "addition",
    "terminology",
    "grammar",
    "locale",
    "style",
    "ambiguity",
    "context_conflict"
  ]),
  importance: enumType(["defect", "question", "suggestion"]),
  explanation: stringType().min(1).max(4e3),
  evidence: arrayType(objectType({ path: stringType().min(1), quote: stringType().min(1) })).min(1).max(12),
  replacement: stringType().max(32e3).nullable(),
  question: stringType().max(2e3).nullable()
}).strict();
const reviewChecks = enumType([
  "meaning",
  "completeness",
  "terminology",
  "fluency",
  "locale",
  "requirements"
]);
const concernResolution = objectType({
  concernId: stringType().uuid(),
  status: enumType(["resolved", "remains", "needs_context"]),
  reason: stringType().trim().min(1).max(2e3)
}).strict();
const legacyReviewerReport = objectType({
  resultId: stringType().uuid(),
  checks: arrayType(
    objectType({
      check: reviewChecks,
      result: enumType(["pass", "finding", "needs_context"]),
      explanation: stringType().min(1).max(2e3)
    })
  ).length(6),
  findings: arrayType(reviewFinding).max(20),
  concernResolutions: arrayType(concernResolution).max(50).optional()
}).strict();
unionType([
  legacyReviewerReport,
  objectType({
    resultId: stringType().uuid(),
    checksCompleted: literalType(true),
    findings: arrayType(reviewFinding).max(20),
    concernResolutions: arrayType(concernResolution).max(50).optional()
  }).strict()
]);
const reviewDecisionInput = objectType({
  requestId: stringType().uuid(),
  resultId: stringType().uuid(),
  expectedRevision: numberType().int().nonnegative(),
  inputHash: stringType().length(64),
  findingIds: arrayType(stringType().min(1)).min(1).max(20),
  action: enumType(["apply", "dismiss", "clarify", "defer"]),
  reason: stringType().trim().min(1).max(4e3),
  evidence: arrayType(stringType().min(1).max(2e3)).max(12).default([]),
  value: stringType().max(32e3).optional(),
  answer: stringType().trim().min(1).max(4e3).optional()
}).strict().superRefine((decision, ctx) => {
  if (decision.action === "apply" && decision.value === void 0)
    ctx.addIssue({
      code: "custom",
      message: "Applying a correction requires the final value."
    });
  if (decision.action === "clarify" && !decision.answer)
    ctx.addIssue({
      code: "custom",
      message: "Clarification requires an answer."
    });
  if (decision.action !== "apply" && decision.value !== void 0)
    ctx.addIssue({
      code: "custom",
      message: "Only apply accepts replacement wording."
    });
  if (decision.action !== "clarify" && decision.answer !== void 0)
    ctx.addIssue({
      code: "custom",
      message: "Only clarify accepts an answer."
    });
  if (new Set(decision.findingIds).size !== decision.findingIds.length)
    ctx.addIssue({ code: "custom", message: "Duplicate finding IDs." });
});

const agentTranslationOutput = recordType(
  recordType(
    objectType({
      value: stringType().max(32e3).refine(
        (value) => value.trim().length > 0,
        "Translation value must not be empty or whitespace-only."
      ),
      questions: arrayType(
        objectType({ question: stringType().trim().min(1).max(2e3) }).strict()
      ).max(20)
    }).strict()
  )
);
const agentReviewOutput = objectType({
  checksCompleted: literalType(true),
  passedIds: arrayType(stringType().regex(/^r(?:0|[1-9]\d*)$/)),
  results: arrayType(
    objectType({
      resultId: stringType().regex(/^r(?:0|[1-9]\d*)$/),
      findings: arrayType(reviewFinding).max(20),
      concernResolutions: arrayType(concernResolution).max(50).optional()
    }).strict()
  )
}).strict();

function validateAgentOutput(operation, expected, raw) {
  const ids = expected.map((item) => item.id);
  const check = (actual, requested) => {
    if (actual.length !== requested.length || new Set(actual).size !== actual.length || actual.some((id) => !requested.includes(id)))
      throw new Error("Output has missing, duplicate or unexpected coverage.");
  };
  if (operation === "review") {
    const output2 = agentReviewOutput.parse(raw);
    check(
      [...output2.passedIds, ...output2.results.map((item) => item.resultId)],
      ids
    );
    if (output2.results.some(
      (result) => !result.findings.length && !result.concernResolutions?.length
    ))
      throw new Error(
        "Use a pass receipt for results without findings or prior concerns."
      );
    return;
  }
  const output = agentTranslationOutput.parse(raw);
  check(Object.keys(output), ids);
  for (const item of expected) {
    if (!item.languages?.length)
      throw new Error(`Missing requested languages for ${item.id}.`);
    check(Object.keys(output[item.id] ?? {}), item.languages);
  }
}

var __defProp$3 = Object.defineProperty;
var __defNormalProp$3 = (obj, key, value) => key in obj ? __defProp$3(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField$3 = (obj, key, value) => __defNormalProp$3(obj, typeof key !== "symbol" ? key + "" : key, value);
class CliRequestError extends Error {
  constructor(input) {
    super(input.message, { cause: input.cause });
    __publicField$3(this, "code");
    __publicField$3(this, "httpStatus");
    __publicField$3(this, "details");
    this.name = "CliRequestError";
    this.code = input.code;
    this.httpStatus = input.httpStatus;
    this.details = input.details;
  }
}

function describeLocalError(error) {
  if (error instanceof SyntaxError)
    return { code: "invalid_json", message: error.message };
  if (error instanceof ZodError) {
    const message = error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
    return { code: "invalid_envelope", message };
  }
  if (error instanceof Error)
    return { code: "invalid_output", message: error.message };
  return { code: "invalid_output", message: String(error) };
}
function classifyServerError(error) {
  if (error instanceof CliRequestError) {
    if (error.code === "agent_review_stale" || error.code === "agent_translation_stale")
      return "stale";
    if (error.code === "agent_batch_conflict" || error.code === "agent_input_mismatch")
      return "conflict";
    if (error.code === "agent_output_invalid" || error.code === "agent_contract_disabled" || error.code === "invalid_input" || error.httpStatus === 400)
      return "invalid";
  }
  return "failed";
}
async function processAgentBatch(params) {
  const { batch } = params;
  let text;
  try {
    text = await readFile(
      join$1(params.directory, "results", `${batch.batchId}.json`),
      "utf8"
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { batchId: batch.batchId, status: "missing" };
    throw error;
  }
  let payload;
  try {
    const parsed = agentResult.parse(JSON.parse(text));
    if (parsed.runId !== params.runId || parsed.batchId !== batch.batchId || parsed.inputHash !== batch.inputHash)
      throw new Error("Result does not match its manifest batch.");
    validateAgentOutput(params.operation, batch.expected, parsed.output);
    payload = {
      ...parsed,
      cliVersion: params.cliVersion,
      provenance: mergeAgentProvenance(
        parsed.provenance,
        ...params.provenanceFallbacks
      )
    };
  } catch (error) {
    return {
      batchId: batch.batchId,
      status: "invalid",
      error: describeLocalError(error)
    };
  }
  if (params.action === "validate")
    return { batchId: batch.batchId, status: "valid_shape" };
  try {
    const receipt = await params.submit(payload);
    return { batchId: batch.batchId, status: "imported", receipt };
  } catch (error) {
    const status = classifyServerError(error);
    if (error instanceof CliRequestError) {
      return {
        batchId: batch.batchId,
        status,
        error: {
          code: error.code ?? "request_failed",
          message: error.message,
          ...error.httpStatus === void 0 ? {} : { httpStatus: error.httpStatus }
        }
      };
    }
    return {
      batchId: batch.batchId,
      status,
      error: {
        code: "request_failed",
        message: error instanceof Error ? error.message : String(error)
      }
    };
  }
}

async function readAgentMetadataFile(path) {
  if (!path) return void 0;
  return agentMetadataFile.parse(JSON.parse(await readFile(path, "utf8")));
}

function getRetryAfterMs(value, now = Date.now()) {
  if (!value) return void 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1e3;
  const date = Date.parse(value);
  if (!Number.isFinite(date) || date <= now) return void 0;
  return date - now;
}

const errorBodySchema = objectType({
  error: unionType([
    stringType(),
    objectType({
      code: stringType().optional(),
      message: stringType(),
      details: unknownType().optional()
    })
  ])
});
async function readCliResponseError(response) {
  let body;
  try {
    body = await response.json();
  } catch {
    body = void 0;
  }
  const parsed = errorBodySchema.safeParse(body);
  if (parsed.success) {
    const error = parsed.data.error;
    return new CliRequestError({
      message: typeof error === "string" ? error : error.message,
      code: typeof error === "string" ? void 0 : error.code,
      httpStatus: response.status,
      details: typeof error === "string" ? void 0 : error.details
    });
  }
  return new CliRequestError({
    message: `Request failed. Status: ${response.statusText || response.status}`,
    code: "request_failed",
    httpStatus: response.status
  });
}

const retryDelays = [250, 750];
const retryableStatuses = /* @__PURE__ */ new Set([408, 429, 500, 502, 503, 504]);
async function requestCliJson(url, init = {}) {
  const method = (init.method ?? "GET").toUpperCase();
  const canRetry = method === "GET" || method === "HEAD";
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(url, withReviewCapability(init));
    } catch (cause) {
      if (!canRetry || attempt === 2) {
        throw new CliRequestError({
          message: "Request failed due to a network error",
          code: "network_error",
          cause
        });
      }
      await sleep$1(retryDelays[attempt] ?? 750);
      continue;
    }
    if (canRetry && attempt < 2 && retryableStatuses.has(response.status)) {
      await response.body?.cancel().catch(() => void 0);
      const baseDelay = retryDelays[attempt] ?? 750;
      const retryAfter = response.status === 429 || response.status === 503 ? getRetryAfterMs(response.headers.get("Retry-After")) : void 0;
      const delay = Math.max(baseDelay, Math.min(retryAfter ?? 0, 5e3));
      await sleep$1(delay);
      continue;
    }
    if (!response.ok) throw await readCliResponseError(response);
    try {
      return await response.json();
    } catch (cause) {
      throw new CliRequestError({
        message: "Server returned invalid JSON",
        code: "invalid_response",
        httpStatus: response.status,
        cause
      });
    }
  }
  throw new CliRequestError({
    message: "Request failed due to a network error",
    code: "network_error"
  });
}
function withReviewCapability(init) {
  const headers = new Headers(init.headers);
  const existing = headers.get("x-babli-client-capabilities");
  const values = new Set(
    (existing ?? "").split(",").map((item) => item.trim()).filter(Boolean)
  );
  values.add(QUALITY_CONTRACT_CAPABILITY);
  headers.set("x-babli-client-capabilities", [...values].join(", "));
  return { ...init, headers };
}
function sleep$1(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeImmutableAgentFile(path, content) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile$1(temporary, content, { flag: "wx" });
    try {
      await link(temporary, path);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST")
        throw error;
      if (await readFile(path, "utf8") !== content)
        throw new Error(
          `Refusing to overwrite different package content: ${path}`
        );
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

async function writeAgentPackage(directory, raw, provenanceDefaults) {
  const { instructions, ...bundle } = agentPackage.parse(raw);
  const manifest = {
    ...bundle,
    ...provenanceDefaults ? { provenanceDefaults } : {},
    batches: bundle.batches.map(({ batchId, inputHash, expected }) => ({
      batchId,
      inputHash,
      expected: bundle.operation === "review" ? expected.map(({ id }) => ({ id })) : expected,
      receipt: null
    }))
  };
  const output = resolve(directory);
  await mkdir(output, { recursive: true });
  await mkdir(join$1(output, "batches"), { recursive: true });
  await mkdir(join$1(output, "results"), { recursive: true });
  if (instructions !== void 0)
    await writeImmutableAgentFile(
      join$1(output, "instructions.md"),
      instructions
    );
  for (const batch of bundle.batches) {
    await writeImmutableAgentFile(
      join$1(output, "batches", `${batch.batchId}.request.json`),
      JSON.stringify(batch.request, null, 2)
    );
    await writeImmutableAgentFile(
      join$1(output, "batches", `${batch.batchId}.response.schema.json`),
      JSON.stringify(batch.responseSchema, null, 2)
    );
  }
  await writeImmutableAgentFile(
    join$1(output, "manifest.json"),
    JSON.stringify(manifest, null, 2)
  );
  return {
    output,
    runId: bundle.runId,
    batches: bundle.batches.length,
    skipped: bundle.skipped
  };
}

async function agentCommand(ctx, input, cliVersion) {
  const base = `${ctx.host}/api/cli/${ctx.projectId}/agent/runs`;
  const request = (url, body) => requestCliJson(url, {
    method: body === void 0 ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      "Content-Type": "application/json"
    },
    ...body === void 0 ? {} : { body: JSON.stringify(body) }
  });
  if (input.action === "prepare") {
    const provenanceDefaults = extractProvenanceDefaults(input.options);
    const requestId = input.options.requestId ?? randomUUID();
    process.stderr.write(
      `Agent preparation request ID: ${requestId}. Reuse --request-id after interrupted preparation.
`
    );
    const { allowUnapprovedSources, includeApproved, ...selection } = agentSelection.parse({
      operation: input.operation,
      requestId,
      ...input.options.source === void 0 ? {} : { source: input.options.source },
      ...input.options.languages === void 0 ? {} : {
        languages: input.options.languages.split(",").map((code) => code.trim()).filter(Boolean)
      },
      keyIds: input.options.keyId,
      sourceWording: input.options.sourceWording,
      replaceExisting: input.options.replaceExisting,
      allowUnapprovedSources: input.options.allowUnapprovedSources,
      includeApproved: input.options.includeApproved,
      batchSize: input.options.batchSize === void 0 ? void 0 : Number(input.options.batchSize),
      ...input.options.recheck === void 0 ? {} : { recheck: input.options.recheck }
    });
    console.info(
      JSON.stringify(
        await writeAgentPackage(
          input.options.output,
          await request(base, {
            ...selection,
            ...allowUnapprovedSources ? { allowUnapprovedSources } : {},
            ...includeApproved ? { includeApproved } : {}
          }),
          provenanceDefaults
        ),
        null,
        2
      )
    );
    return;
  }
  if (input.action === "download") {
    const provenanceDefaults = extractProvenanceDefaults(input.options);
    console.info(
      JSON.stringify(
        await writeAgentPackage(
          input.output,
          await request(`${base}/${encodeURIComponent(input.runId)}`),
          provenanceDefaults
        ),
        null,
        2
      )
    );
    return;
  }
  const bundle = agentPackage.parse(
    JSON.parse(await readFile(join$1(input.directory, "manifest.json"), "utf8"))
  );
  if (bundle.projectId !== ctx.projectId)
    throw new Error("Package belongs to another project.");
  if (input.action === "status") {
    const status = agentPackage.parse(await request(`${base}/${bundle.runId}`));
    console.info(
      JSON.stringify(
        {
          runId: status.runId,
          skipped: status.skipped,
          batches: status.batches.map(
            ({ batchId, receipt, status: state }) => ({
              batchId,
              receipt,
              status: state ?? (receipt ? "imported" : "awaiting_output")
            })
          )
        },
        null,
        2
      )
    );
    return;
  }
  const cliDefaults = extractProvenanceDefaults(input.options);
  const metadata = await readAgentMetadataFile(input.options.metadata);
  const results = [];
  for (const batch of bundle.batches) {
    const common = {
      directory: input.directory,
      runId: bundle.runId,
      operation: bundle.operation,
      batch,
      cliVersion,
      provenanceFallbacks: [
        metadata?.batches?.[batch.batchId],
        cliDefaults,
        metadata?.defaults,
        bundle.provenanceDefaults
      ]
    };
    results.push(
      await processAgentBatch(
        input.action === "import" ? {
          ...common,
          action: "import",
          submit: (payload) => request(`${base}/${bundle.runId}`, payload)
        } : { ...common, action: "validate" }
      )
    );
  }
  const counts = {
    total: results.length,
    imported: results.filter((item) => item.status === "imported").length,
    valid: results.filter((item) => item.status === "valid_shape").length,
    missing: results.filter((item) => item.status === "missing").length,
    invalid: results.filter((item) => item.status === "invalid").length,
    stale: results.filter((item) => item.status === "stale").length,
    conflict: results.filter((item) => item.status === "conflict").length,
    failed: results.filter((item) => item.status === "failed").length
  };
  const okStatus = input.action === "import" ? "imported" : "valid_shape";
  const incomplete = results.some((item) => item.status !== okStatus);
  console.info(
    JSON.stringify({ runId: bundle.runId, summary: counts, results }, null, 2)
  );
  return incomplete ? 2 : 0;
}

var __defProp$2 = Object.defineProperty;
var __defNormalProp$2 = (obj, key, value) => key in obj ? __defProp$2(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField$2 = (obj, key, value) => __defNormalProp$2(obj, typeof key !== "symbol" ? key + "" : key, value);
class CliError extends Error {
  constructor(code, message, details, hint) {
    super(message);
    __publicField$2(this, "code", code);
    __publicField$2(this, "details", details);
    __publicField$2(this, "hint", hint);
  }
}

function configNotFound() {
  return new CliError(
    "config_not_found",
    "No Babli config file found. Run `babli init` or switch to your project directory."
  );
}

function keyIdentity(key) {
  return JSON.stringify([key.namespace, key.key]);
}

const SCOPED_PUSH_PREVIEW_CAPABILITY = "scoped-push-preview-v1";
const pushPreviewSelection = objectType({
  keys: arrayType(stringType().min(1).max(1e3)).max(1e3),
  namespaces: arrayType(stringType().min(1).max(1e3)).max(1e3),
  prune: booleanType(),
  localKeys: arrayType(
    objectType({
      key: stringType().min(1),
      namespace: stringType(),
      translations: recordType(
        stringType().min(1).max(50),
        stringType().regex(/^[a-f0-9]{64}$/).nullable()
      )
    })
  ).max(25e4)
}).strict().refine(
  (input) => {
    const patterns = [...input.keys, ...input.namespaces];
    return patterns.length <= 64 && patterns.reduce((sum, pattern) => sum + pattern.length, 0) <= 4096 && patterns.every((pattern) => !/[{}]/.test(pattern));
  },
  { message: "Selection requires the complete lookup" }
).refine((input) => input.keys.length + input.namespaces.length > 0, {
  message: "A key or namespace selection is required"
}).refine(
  (input) => new Set(input.localKeys.map(keyIdentity)).size === input.localKeys.length,
  {
    message: "Local key identities must be unique"
  }
);

const SCOPED_SYNC_CAPABILITY = "scoped-sync-v1";
const scopedSyncSelection = objectType({
  selection: pushPreviewSelection,
  selectedKeys: arrayType(stringType().min(1).max(2001)).max(25e4).optional(),
  includeWithheldChanges: booleanType(),
  keysToRemove: arrayType(objectType({ key: stringType(), namespace: stringType() }).strict()).max(25e4).optional()
}).strict();

function getNamespace$1(key) {
  if ("namespace" in key) {
    return key.namespace;
  }
  return key.local?.namespace ?? key.server?.namespace ?? "";
}
function getComparisonKey(key) {
  return `${getNamespace$1(key)}:${key.key}`;
}
function formatNamespacedKey(key) {
  const namespace = getNamespace$1(key);
  return namespace ? `${key.key} [${namespace}]` : key.key;
}

function createPushPreviewManifest(local) {
  return Object.values(local.mergedKeysByKeyByNamespace).flatMap(
    (keys) => Object.values(keys).map((key) => ({
      key: key.key,
      namespace: getNamespace$1(key),
      translations: Object.fromEntries(
        Object.entries(key.translations).map(([language, translation]) => [
          language,
          translation.local?.value == null ? null : createHash("sha256").update(translation.local.value).digest("hex")
        ])
      )
    }))
  );
}

const COMPACT_CLI_QUALITY_HEADER = "X-Babli-Quality";
const COMPACT_CLI_QUALITY_VERSION = "compact-v1";
function summarizeCliQuality(quality) {
  if (quality && "approved" in quality) return quality;
  return {
    approved: hasCurrentApproval(quality),
    blocked: Boolean(quality?.unresolvedConcernIds.length)
  };
}

async function fetchServerKeys(host, projectId, accessToken) {
  return requestCliJson(`${host}/api/cli/${projectId}/allKeys`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      [COMPACT_CLI_QUALITY_HEADER]: COMPACT_CLI_QUALITY_VERSION
    }
  });
}
async function fetchProjectInfo(host, projectId, accessToken) {
  const result = await requestCliJson(
    `${host}/api/cli/${projectId}/project`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    }
  );
  return result.project;
}
async function getCliProject(host, projectId, accessToken) {
  return fetchCliJson(`${host}/api/cli/${projectId}/project`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
}
async function requestTranslation(host, projectId, accessToken, keys, model = "production", maxCreditUnits, quality) {
  return requestCliJson(
    `${host}/api/cli/${projectId}/translate`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        keys,
        model,
        maxCreditUnits,
        ...qualityFields(quality)
      })
    }
  );
}
async function estimateTranslation(host, projectId, accessToken, keys, model = "production", quality) {
  return requestCliJson(
    `${host}/api/cli/${projectId}/estimate`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ keys, model, ...qualityFields(quality) })
    }
  );
}
function qualityFields(quality) {
  return {
    ...quality?.primaryLanguage ? { primaryLanguage: quality.primaryLanguage } : {},
    ...quality?.referenceMode ? { referenceMode: quality.referenceMode } : {},
    ...quality?.replaceExisting ? { replaceExisting: true } : {},
    ...quality?.allowUnapprovedSources ? { allowUnapprovedSources: true } : {}
  };
}
async function fetchJobStatus(host, projectId, accessToken, jobId, includeProcesses = false) {
  const result = await requestCliJson(
    `${host}/api/cli/${projectId}/job/${jobId}${includeProcesses ? "?processes=1" : ""}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    }
  );
  if (includeProcesses && !result.processes)
    throw new Error(
      "This server does not support listing translation processes."
    );
  return { ...result, failures: result.failures ?? [] };
}
async function fetchQuestions(host, projectId, accessToken, scope) {
  const json = await requestCliJson(
    `${host}/api/cli/${projectId}/questions${scope ? `?scope=${encodeURIComponent(JSON.stringify(scope))}` : ""}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (scope && json.scopeVersion !== 1)
    throw new CliRequestError({
      code: "unsupported_question_scope",
      message: "This server does not support scoped question inspection. Update the server before trusting job-scoped follow-up."
    });
  return json.questions;
}
async function submitAnswers(host, projectId, accessToken, answers) {
  return requestCliJson(`${host}/api/cli/${projectId}/answers`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ answers })
  });
}
async function fetchPendingReviews(host, projectId, accessToken) {
  const json = await requestCliJson(
    `${host}/api/cli/${projectId}/pendingReviews`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  return json.pending;
}
async function pingServer(host, cliVersion) {
  let json;
  try {
    json = await requestCliJson(`${host}/api/cli/ping`);
  } catch (error) {
    if (!(error instanceof CliRequestError)) throw error;
    throw new CliError(
      "server_unreachable",
      `Could not connect to server at ${host}`
    );
  }
  const baseVersion = (v) => v.replace(/[-+].*$/, "");
  if (baseVersion(json.cliVersion) !== baseVersion(cliVersion)) {
    console.warn(
      `Your CLI version is different from the server version, please update. Your version is ${cliVersion}, but the server is ${json.cliVersion}.`
    );
  }
  return json;
}
async function listCliKeys(host, projectId, accessToken, options) {
  const searchParams = new URLSearchParams();
  if (options.includeArchived) {
    searchParams.set("includeArchived", "true");
  }
  if (options.query) {
    searchParams.set("query", options.query);
  }
  const suffix = searchParams.size ? `?${searchParams.toString()}` : "";
  return fetchCliJson(`${host}/api/cli/${projectId}/keys${suffix}`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
}
async function getCliKey(host, projectId, accessToken, input) {
  return postCliJson(
    `${host}/api/cli/${projectId}/keys/get`,
    accessToken,
    input
  );
}
async function addCliKey(host, projectId, accessToken, input) {
  return postCliJson(`${host}/api/cli/${projectId}/keys`, accessToken, input);
}
async function updateCliKey(host, projectId, accessToken, input) {
  return patchCliJson(
    `${host}/api/cli/${projectId}/keys/update`,
    accessToken,
    input
  );
}
async function renameCliKey(host, projectId, accessToken, input) {
  return patchCliJson(
    `${host}/api/cli/${projectId}/keys/rename`,
    accessToken,
    input
  );
}
async function archiveCliKey(host, projectId, accessToken, input) {
  return postCliJson(
    `${host}/api/cli/${projectId}/keys/archive`,
    accessToken,
    input
  );
}
async function unarchiveCliKey(host, projectId, accessToken, input) {
  return postCliJson(
    `${host}/api/cli/${projectId}/keys/unarchive`,
    accessToken,
    input
  );
}
async function upsertCliTranslation(host, projectId, accessToken, input) {
  return postCliJson(
    `${host}/api/cli/${projectId}/translations/upsert`,
    accessToken,
    input
  );
}
async function listCliOrganizations(host, accessToken) {
  return fetchCliJson(`${host}/api/cli/organizations`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
}
async function createCliProject(host, accessToken, input) {
  return postCliJson(`${host}/api/cli/projects`, accessToken, input);
}
async function postCliJson(url, accessToken, body) {
  return fetchCliJson(url, {
    body: JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    method: "POST"
  });
}
async function patchCliJson(url, accessToken, body) {
  return fetchCliJson(url, {
    body: JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    method: "PATCH"
  });
}
async function fetchCliJson(url, init) {
  return requestCliJson(url, init);
}

async function fetchSyncKeys(context, input, localKeys) {
  const scope = input.action === "pull" ? input.options : input.action === "push" || input.action === "status" ? input : void 0;
  const supportsSync = context.capabilities.includes(SCOPED_SYNC_CAPABILITY);
  const supportsPreview = input.action === "push" && input.dryRun && !input.keysToRemove?.length && context.capabilities.includes(SCOPED_PUSH_PREVIEW_CAPABILITY);
  const selection = scope && (scope.keys?.length ?? 0) + (scope.namespaces?.length ?? 0) > 0 && (supportsSync || supportsPreview) ? pushPreviewSelection.safeParse({
    keys: scope.keys ?? [],
    namespaces: scope.namespaces ?? [],
    prune: input.action === "push" && input.prune === true,
    localKeys: input.action === "push" ? createPushPreviewManifest(localKeys) : []
  }) : null;
  const selectedKeys = input.action === "status" ? input.selectedKeys : input.action === "pull" ? input.options.selectedKeys : void 0;
  const scoped = selection?.success && supportsSync ? scopedSyncSelection.safeParse({
    selection: selection.data,
    selectedKeys: selectedKeys ? [...selectedKeys] : void 0,
    includeWithheldChanges: input.action === "push",
    keysToRemove: input.action === "push" ? input.keysToRemove : void 0
  }) : null;
  const request = scoped?.success ? { endpoint: "scopedSync", data: scoped.data } : selection?.success && supportsPreview ? { endpoint: "pushPreview", data: selection.data } : null;
  if (!request)
    return {
      keys: await fetchServerKeys(
        context.host,
        context.projectId,
        context.accessToken
      )
    };
  return requestCliJson(
    `${context.host}/api/cli/${context.projectId}/${request.endpoint}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${context.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(request.data)
    }
  );
}

const languageCode = stringType().min(1);
const fields = {
  term: stringType().min(1),
  sourceLanguageCode: languageCode,
  description: stringType().nullable().optional(),
  translations: recordType(languageCode, stringType()).optional()
};
const glossaryUpsertSchema = objectType(fields).strict();
const glossaryUpdateSchema = objectType({
  ...fields,
  term: fields.term.optional(),
  sourceLanguageCode: fields.sourceLanguageCode.optional(),
  removeTranslations: arrayType(languageCode).optional()
}).strict().refine(
  (input) => Object.values(input).some((value) => value !== void 0),
  {
    message: "Provide at least one field to update."
  }
).refine(
  (input) => !input.removeTranslations?.some(
    (code) => input.translations?.[code] !== void 0
  ),
  { message: "Cannot set and remove the same translation." }
);
const glossaryFileSchema = objectType({
  version: literalType(1),
  terms: arrayType(glossaryUpsertSchema).max(1e4)
}).strict().superRefine((file, ctx) => {
  const seen = /* @__PURE__ */ new Set();
  file.terms.forEach((term, index) => {
    const identity = JSON.stringify([term.term, term.sourceLanguageCode]);
    if (seen.has(identity)) {
      ctx.addIssue({
        code: ZodIssueCode.custom,
        path: ["terms", index],
        message: "Duplicate term and source language."
      });
    }
    seen.add(identity);
  });
});

function administrationRequest(ctx, path, method = "GET", body) {
  return requestCliJson(`${ctx.host}/api/cli/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      "Content-Type": "application/json"
    },
    ...body === void 0 ? {} : { body: JSON.stringify(body) }
  });
}

function parseGlossaryTranslations(items) {
  const translations = {};
  for (const item of items) {
    const separator = item.indexOf("=");
    if (separator < 1 || !item.slice(0, separator).trim())
      throw new Error("Use --translation language=value.");
    const code = item.slice(0, separator).trim();
    if (Object.hasOwn(translations, code))
      throw new Error(`Duplicate --translation for ${code}.`);
    Object.defineProperty(translations, code, {
      value: item.slice(separator + 1),
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  return translations;
}

function printJson(value) {
  console.info(JSON.stringify(value, null, 2));
}

async function readMutuallyExclusiveValue(input) {
  if (input.direct !== void 0 && input.file !== void 0) {
    throw new Error(
      `Use either ${input.directName} or ${input.fileName}, not both.`
    );
  }
  if (input.direct !== void 0) {
    return input.direct;
  }
  if (input.file === void 0) {
    if (input.required) {
      throw new Error(`Provide ${input.directName} or ${input.fileName}.`);
    }
    return void 0;
  }
  if (input.file === "-") {
    if (stdin.isTTY && input.flags.noInteraction) {
      throw new Error(
        `${input.fileName} - would read from an interactive terminal.`
      );
    }
    return readStdin();
  }
  return fs__default.readFile(input.file, "utf8");
}
async function readStdin() {
  const chunks = [];
  for await (const chunk of stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function resolveGlossaryScope(ctx, options) {
  if (options.project !== void 0 && options.organization !== void 0)
    throw new Error("Use either --project or --organization, not both.");
  if (options.organization !== void 0) {
    if (!options.organization.trim())
      throw new Error("Organization id cannot be blank.");
    return new URLSearchParams({ organizationId: options.organization });
  }
  const projectId = options.project ?? ctx.projectId;
  if (!projectId?.trim())
    throw new Error(
      "Provide --project, --organization, or a babli.json project."
    );
  return new URLSearchParams({ projectId });
}

async function writeJsonFile(filename, value) {
  const output = path$1.resolve(filename);
  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    await fs$1.writeFile(temporary, `${JSON.stringify(value, null, 2)}
`, {
      flag: "wx"
    });
    await fs$1.rename(temporary, output);
  } finally {
    await fs$1.rm(temporary, { force: true });
  }
  return output;
}

async function glossaryCommand(ctx, input) {
  const { action, options } = input;
  const query = resolveGlossaryScope(ctx, options);
  const base = `glossary?${query}`;
  let result;
  let status = "ok";
  switch (action) {
    case "list": {
      if (options.includeInherited) query.set("includeInherited", "true");
      result = await administrationRequest(
        ctx,
        `glossary?${query}`
      );
      break;
    }
    case "get": {
      result = await administrationRequest(
        ctx,
        `glossary/${encodeURIComponent(unwrap(input.id))}?${query}`
      );
      break;
    }
    case "upsert":
    case "update": {
      const fields = {
        term: options.term,
        sourceLanguageCode: options.sourceLanguage,
        description: options.description,
        translations: options.translation === void 0 ? void 0 : parseGlossaryTranslations(options.translation),
        ...action === "update" ? { removeTranslations: options.removeTranslation } : {}
      };
      const body = action === "upsert" ? glossaryUpsertSchema.parse(fields) : glossaryUpdateSchema.parse(fields);
      const path = action === "upsert" ? base : `glossary/${encodeURIComponent(unwrap(input.id))}?${query}`;
      result = await administrationRequest(
        ctx,
        path,
        action === "upsert" ? "PUT" : "PATCH",
        body
      );
      status = "updated";
      break;
    }
    case "remove": {
      result = await administrationRequest(
        ctx,
        `glossary/${encodeURIComponent(unwrap(input.id))}?${query}`,
        "DELETE"
      );
      status = "removed";
      break;
    }
    case "move-to-organization": {
      if (!query.has("projectId"))
        throw new Error(
          "Moving a term requires --project or a babli.json project."
        );
      result = await administrationRequest(
        ctx,
        `glossary/${encodeURIComponent(unwrap(input.id))}/move-to-organization?${query}`,
        "POST"
      );
      status = "moved";
      break;
    }
    case "export": {
      const { terms } = await administrationRequest(
        ctx,
        base
      );
      const file = glossaryFileSchema.parse({
        version: 1,
        terms: terms.map(
          ({ term, sourceLanguageCode, description, translations }) => ({
            term,
            sourceLanguageCode,
            description,
            translations
          })
        )
      });
      const output = await writeJsonFile(unwrap(options.output), file);
      result = { output, count: terms.length };
      status = "exported";
      break;
    }
    case "import": {
      const text = await readMutuallyExclusiveValue({
        file: unwrap(options.file),
        directName: "--file",
        fileName: "--file",
        flags: ctx.flags,
        required: true
      });
      const file = glossaryFileSchema.parse(
        JSON.parse(unwrap(text))
      );
      result = await administrationRequest(
        ctx,
        `glossary/import?${query}`,
        "POST",
        { file, dryRun: options.dryRun === true }
      );
      status = options.dryRun ? "dry_run" : "imported";
      break;
    }
    default:
      assertNever(action);
  }
  if (ctx.flags.json) {
    printJson({
      version: 1,
      command: `glossary_${action.replaceAll("-", "_")}`,
      status,
      ...result
    });
  } else if ("terms" in result) {
    const terms = result.terms;
    if (!terms.length) console.info("No glossary terms found.");
    for (const term of terms)
      console.info(
        `${term.id} [${term.projectId ? `project:${term.projectId}` : `organization:${term.organizationId}`}] ${term.term} (${term.sourceLanguageCode}) ${JSON.stringify(term.translations)}${term.description ? ` \u2014 ${term.description}` : ""}`
      );
  } else console.info(JSON.stringify(result, null, 2));
}

const Reset = "\x1B[0m";
const Bold = "\x1B[1m";
const Dim = "\x1B[2m";
const FgRed = "\x1B[31m";
const FgGreen = "\x1B[32m";
const FgYellow = "\x1B[33m";
const FgBlue = "\x1B[34m";

function analyzeFilePatterns({
  translationFilesConfig,
  defaultFilePattern
}) {
  const translationFilesConfigsByLang = /* @__PURE__ */ new Map();
  for (const file of translationFilesConfig) {
    if ("languages" in file && file.languages) {
      if (Array.isArray(file.languages)) {
        for (const lang of file.languages) {
          translationFilesConfigsByLang.set(lang, file);
        }
      } else if (typeof file.languages === "string") {
        translationFilesConfigsByLang.set(file.languages, file);
      }
    }
  }
  function firstFilePatternWithoutLanguage() {
    for (const file of translationFilesConfig) {
      if (!("languages" in file)) {
        return file.path;
      }
    }
    return void 0;
  }
  const alreadyWarned = /* @__PURE__ */ new Set();
  function warnMissingPatternForLanguage(lang) {
    if (alreadyWarned.has(lang)) {
      return;
    }
    alreadyWarned.add(lang);
    console.warn(
      `${FgYellow}Could not determine file path for language: ${lang}${Reset}`
    );
  }
  function getFilePatternOrPath({
    lang
  }) {
    const file = translationFilesConfigsByLang.get(lang);
    if (file) {
      return file.path;
    } else {
      const defaultPath = defaultFilePattern ?? firstFilePatternWithoutLanguage();
      if (defaultPath) {
        return defaultPath;
      } else {
        warnMissingPatternForLanguage(lang);
        return void 0;
      }
    }
  }
  return {
    getFilePatternOrPath
  };
}

const zFileFormat = enumType([
  "json",
  "yaml",
  "neon",
  "flutterArb",
  "typescript",
  "po",
  "csv"
]);
const defaultHost = "https://www.babli.ai";
const zYamlOptions = objectType({
  version: stringType().optional(),
  lineWidth: numberType().int().nonnegative().optional().describe(
    "Preferred YAML line width on pull. Defaults to 80. Use 0 to disable wrapping."
  )
});
const zFileOptions = objectType({
  nested: booleanType().default(true).describe(
    `Define if keys should be exported as nested values \`{ "a": { "b": "x"}}\` or not nested \`{ "a.b": "x" }\``
  ),
  topLevelLanguageCode: booleanType().default(false),
  pullWithEmptyValues: booleanType().default(false),
  yaml: zYamlOptions.default({}),
  sortBy: unionType([literalType("key"), literalType("value"), literalType("original")]).default("original")
});
const zTranslationFileConfig = objectType({
  path: stringType().describe(
    "The path to the translation file. Use {{lang}} placeholder to define the language code."
  ),
  /**
   * when not provided, we will use all languages found by the pattern for push, and all languages not included in other patterns for pull
   */
  languages: arrayType(stringType()).describe(
    "Babli will autodetect languages by default, but in case you need different languages with different languages, you can define the languages here."
  ).optional(),
  format: zFileFormat.optional().describe(
    "Babli will autodetect format from file extensions. But if using non-standard extensions, you can change format here."
  ),
  namespace: stringType().optional().describe(
    "Fixed namespace for all keys from this file entry. Mutually exclusive with {{namespace}} in path."
  ),
  mapLocalToRemote: recordType(stringType(), stringType()).optional().describe(
    'Maps local file language codes to remote Babli language codes. E.g. { "en": "en-US", "de": "de-DE" }. Unmapped codes pass through as-is.'
  ),
  transform: stringType().optional().describe(
    "Path to a custom transform file (.ts/.js) for non-standard file formats. The transform handles push/pull for all languages in a single file."
  )
}).merge(zFileOptions);
const zConfigFileInternal = objectType({
  projectId: stringType().describe("The project ID. You can find it in the project settings."),
  sortBy: unionType([literalType("key"), literalType("value"), literalType("original")]).default("original").describe("How to sort the keys in the file"),
  /**
   * this is needed for the case when we have multiple files with pattern
   */
  defaultFilePattern: stringType().optional().describe("HIDDEN"),
  translationFiles: arrayType(zTranslationFileConfig).describe("Source files for the translations."),
  // defaultFormat: zFileFormat.optional(),
  // defaultOptions: zFileOptions.optional(),
  defaultFile: stringType().optional().describe("HIDDEN"),
  /**
   * for development only
   */
  host: stringType().default(defaultHost).describe("HIDDEN"),
  emptyValueString: stringType().nullable().default(null).describe(
    `In case you use some specific value to mark the value is not translated yet,
For example 'NOT_TRANSLATED' or an empty string, You can define it here.`
  )
});
const zTranslationFileConfigInput = zTranslationFileConfig.extend({
  /**
   * the same as languages with only one language
   */
  language: stringType().optional()
});
const zConfigFileInput = zConfigFileInternal.extend({
  translationFiles: arrayType(zTranslationFileConfigInput)
});

function compareTranslationValues(local, server, emptyValueString) {
  return {
    missingOnLocal: local == null && server != null && !(emptyValueString === "" && server === ""),
    missingOnServer: server == null && local != null,
    different: local != null && server != null && local !== server
  };
}

function compareLocalAndServer(languagesOnServer, languagesOnLocal, mergedKeysByKeyByNamespace, emptyValueString) {
  const missingLanguagesOnLocal = /* @__PURE__ */ new Set();
  const missingLanguagesOnServer = /* @__PURE__ */ new Set();
  for (const lang of languagesOnServer) {
    if (!languagesOnLocal.has(lang)) {
      missingLanguagesOnLocal.add(lang);
    }
  }
  for (const lang of languagesOnLocal) {
    if (!languagesOnServer.has(lang)) {
      missingLanguagesOnServer.add(lang);
    }
  }
  const missingKeysOnLocal = {};
  const missingKeysOnServer = {};
  const missingTranslationsOnLocalPerLanguage = {};
  const missingTranslationsOnServerPerLanguage = {};
  const differentTranslationsLanguage = {};
  const missingOrDifferentKeysOnServer = {};
  for (const mergedKeysByKey of Object.values(mergedKeysByKeyByNamespace)) {
    for (const key of Object.values(mergedKeysByKey)) {
      if (!key.local) {
        missingKeysOnLocal[getComparisonKey(key)] = key;
      }
      if (!key.server) {
        const comparisonKey = getComparisonKey(key);
        missingKeysOnServer[comparisonKey] = key;
        missingOrDifferentKeysOnServer[comparisonKey] = key;
      }
      for (const [lang, translation] of Object.entries(key.translations)) {
        const difference = compareTranslationValues(
          translation?.local?.value,
          translation?.server?.currentValue,
          emptyValueString
        );
        if (difference.missingOnLocal) {
          missingTranslationsOnLocalPerLanguage[lang] ?? (missingTranslationsOnLocalPerLanguage[lang] = []);
          missingTranslationsOnLocalPerLanguage[lang].push(key);
        }
        if (difference.missingOnServer) {
          missingTranslationsOnServerPerLanguage[lang] ?? (missingTranslationsOnServerPerLanguage[lang] = []);
          missingTranslationsOnServerPerLanguage[lang].push(key);
          missingOrDifferentKeysOnServer[getComparisonKey(key)] = key;
        }
        if (difference.different) {
          differentTranslationsLanguage[lang] ?? (differentTranslationsLanguage[lang] = []);
          differentTranslationsLanguage[lang].push(key);
          missingOrDifferentKeysOnServer[getComparisonKey(key)] = key;
        }
      }
    }
  }
  let needPull = false;
  let needPush = false;
  if (missingLanguagesOnLocal.size !== 0) {
    needPull = true;
  }
  if (missingLanguagesOnServer.size !== 0) {
    needPush = true;
  }
  if (Object.keys(missingKeysOnLocal).length !== 0) {
    needPull = true;
  }
  if (Object.keys(missingKeysOnServer).length !== 0) {
    needPush = true;
  }
  if (Object.keys(missingTranslationsOnLocalPerLanguage).length !== 0) {
    needPull = true;
  }
  if (Object.keys(missingTranslationsOnServerPerLanguage).length !== 0) {
    needPush = true;
  }
  if (Object.keys(differentTranslationsLanguage).length !== 0) {
    needPush = true;
  }
  return {
    needPull,
    needPush,
    missingLanguagesOnServer,
    missingKeysOnServer,
    missingTranslationsOnServerPerLanguage,
    differentTranslationsLanguage,
    missingKeysOnLocal,
    missingTranslationsOnLocalPerLanguage,
    missingOrDifferentKeysOnServer
  };
}

function computePushPlan(comparison) {
  const newLanguages = Array.from(
    comparison.missingLanguagesOnServer
  ).map((lang) => ({
    code: lang,
    instructions: null,
    name: null
  }));
  const newKeys = Object.values(comparison.missingKeysOnServer).map(
    (key) => key.key
  );
  const missingTranslationsPerLanguage = {};
  for (const [lang, keys] of Object.entries(
    comparison.missingTranslationsOnServerPerLanguage
  )) {
    missingTranslationsPerLanguage[lang] = keys.map((k) => k.key);
  }
  const conflicts = [];
  for (const [lang, keys] of Object.entries(
    comparison.differentTranslationsLanguage
  )) {
    for (const key of keys) {
      const local = key.translations[lang]?.local?.value;
      const server = key.translations[lang]?.server?.currentValue;
      if (local != void 0 && server != void 0) {
        conflicts.push({
          key: key.key,
          language: lang,
          localValue: local,
          serverValue: server
        });
      }
    }
  }
  const hasChanges = (comparison.keysToRemove?.length ?? 0) > 0 || newLanguages.length > 0 || newKeys.length > 0 || Object.keys(missingTranslationsPerLanguage).length > 0 || conflicts.length > 0;
  return {
    newLanguages,
    newKeys,
    missingTranslationsPerLanguage,
    conflicts,
    keysToRemove: comparison.keysToRemove ?? [],
    hasChanges
  };
}
function buildPushPayload(projectId, comparison) {
  return {
    projectId,
    newLanguages: Array.from(comparison.missingLanguagesOnServer).map(
      (lang) => ({
        code: lang,
        instructions: null,
        name: null
      })
    ),
    input: {
      markAllAsPreferred: false,
      keysToRemove: comparison.keysToRemove ?? [],
      keys: Object.values(comparison.missingOrDifferentKeysOnServer).map(
        (key) => buildKeyPayload(key)
      )
    }
  };
}
function buildKeyPayload(key) {
  return {
    key: key.key,
    description: key.local?.description,
    namespace: key.local?.namespace ?? "",
    source: key.local?.source ?? "",
    translations: Object.entries(key.translations).map(([lang, translation]) => {
      const value = translation.local?.value;
      if (value === void 0 || value === null) {
        return null;
      }
      return { language: lang, value };
    }).filter(nonNullable)
  };
}

function computeStatus(comparison, languagesOnServer, languagesOnLocal) {
  const synced = [...languagesOnServer].filter((l) => languagesOnLocal.has(l));
  const localOnly = [...languagesOnLocal].filter(
    (l) => !languagesOnServer.has(l)
  );
  const serverOnly = [...languagesOnServer].filter(
    (l) => !languagesOnLocal.has(l)
  );
  const newKeys = Object.values(
    comparison.missingKeysOnServer
  ).map((key) => ({
    key: key.key,
    namespace: getNamespace$1(key)
  }));
  const changedValues = [];
  for (const [lang, keys] of Object.entries(
    comparison.differentTranslationsLanguage
  )) {
    for (const key of keys) {
      const local = key.translations[lang]?.local?.value;
      const server = key.translations[lang]?.server?.currentValue;
      if (local != void 0 && server != void 0) {
        changedValues.push({
          key: key.key,
          language: lang,
          localValue: local,
          serverValue: server
        });
      }
    }
  }
  const missingTranslationsOnServer = {};
  for (const [lang, keys] of Object.entries(
    comparison.missingTranslationsOnServerPerLanguage
  )) {
    missingTranslationsOnServer[lang] = keys.map((k) => k.key);
  }
  const missingKeys = Object.values(
    comparison.missingKeysOnLocal
  ).map((key) => ({
    key: key.key,
    namespace: getNamespace$1(key)
  }));
  const missingTranslationsOnLocal = {};
  for (const [lang, keys] of Object.entries(
    comparison.missingTranslationsOnLocalPerLanguage
  )) {
    missingTranslationsOnLocal[lang] = keys.map((k) => k.key);
  }
  const serverOnlyKeys = Object.values(
    comparison.missingKeysOnLocal
  ).map((key) => ({
    key: key.key,
    namespace: getNamespace$1(key)
  }));
  return {
    languages: { synced, localOnly, serverOnly },
    toPush: {
      newKeys,
      changedValues,
      missingTranslations: missingTranslationsOnServer
    },
    toPull: {
      missingKeys,
      missingTranslations: missingTranslationsOnLocal
    },
    issues: { serverOnlyKeys },
    needPush: comparison.needPush,
    needPull: comparison.needPull
  };
}

function detectFormatFromExtension(fileName) {
  const extension = fileName.split(".").pop();
  if (extension === "json") {
    return "json";
  }
  if (extension === "yml" || extension === "yaml") {
    return "yaml";
  }
  if (extension === "neon") {
    return "neon";
  }
  if (extension === "arb") {
    return "flutterArb";
  }
  if (extension === "ts" || extension === "tsx" || extension === "js") {
    return "typescript";
  }
  if (extension === "po") {
    return "po";
  }
  if (extension?.toLowerCase() === "csv") {
    return "csv";
  }
  return void 0;
}

const manuallyIgnored = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  ".next",
  ".cache",
  "dist",
  "build"
]);
async function findIgnorePatterns(fileAPI, basePath = ".") {
  let gitIgnoreFile = "";
  try {
    const gitIgnorePath = basePath === "." ? ".gitignore" : `${basePath}/.gitignore`;
    if (await fileAPI.fileExists(gitIgnorePath)) {
      gitIgnoreFile = await fileAPI.readFile(gitIgnorePath);
    }
  } catch {
  }
  const ig = ignore().add(gitIgnoreFile);
  return {
    ig,
    shouldIgnore: (path) => {
      const parts = path.split("/");
      const lastPart = parts[parts.length - 1];
      return ig.ignores(path) || manuallyIgnored.has(lastPart);
    }
  };
}

const popularLanguagesToDetect = /* @__PURE__ */ new Set([
  "en",
  "en-US",
  "en-GB",
  "es",
  "es-ES",
  "es-MX",
  "fr",
  "fr-FR",
  "fr-CA",
  "de",
  "de-DE",
  "de-AT",
  "zh",
  "zh-CN",
  "zh-TW",
  "zh-HK",
  "pt",
  "pt-PT",
  "pt-BR",
  "ru",
  "ru-RU",
  "ja",
  "ja-JP",
  "ar",
  "ar-SA",
  "ar-EG",
  "it",
  "it-IT",
  "nl",
  "nl-NL",
  "nl-BE",
  "ko",
  "ko-KR",
  "hi",
  "hi-IN",
  "tr",
  "tr-TR",
  "pl",
  "pl-PL",
  "id",
  "id-ID",
  "ms",
  "ms-MY",
  "th",
  "th-TH",
  "vi",
  "vi-VN",
  "sv",
  "sv-SE",
  "da",
  "da-DK",
  "fi",
  "fi-FI",
  "no",
  "no-NO",
  "cs",
  "cs-CZ",
  "sk",
  "sk-SK",
  "el",
  "el-GR",
  "hu",
  "hu-HU",
  "ro",
  "ro-RO",
  "bg",
  "bg-BG",
  "uk",
  "uk-UA",
  "he",
  "he-IL",
  "hr",
  "hr-HR",
  "ca",
  "ca-ES",
  "sr",
  "sr-RS",
  "sl",
  "sl-SI",
  "lt",
  "lt-LT"
]);

const contriesPerLanguage = {
  ab: ["GE"],
  aa: ["ER", "DJ"],
  af: ["ZA", "NA"],
  ak: ["GH"],
  sq: ["AL", "XK"],
  am: ["ET"],
  ar: [
    "DZ",
    "BH",
    "TD",
    "KM",
    "DJ",
    "EG",
    "ER",
    "IQ",
    "IL",
    "JO",
    "KW",
    "LB",
    "LY",
    "MR",
    "MA",
    "OM",
    "PS",
    "QA",
    "SA",
    "SO",
    "SS",
    "SD",
    "SY",
    "TN",
    "AE",
    "YE"
  ],
  an: ["ES"],
  hy: ["AM"],
  as: ["IN"],
  av: ["RU"],
  ae: [],
  ay: ["BO"],
  az: ["AZ"],
  bm: ["ML"],
  ba: ["RU"],
  eu: ["ES"],
  be: ["BY"],
  bn: ["BD", "IN"],
  bh: ["IN"],
  bi: ["VU"],
  bs: ["BA"],
  br: ["FR"],
  bg: ["BG"],
  my: ["MM"],
  ca: ["ES", "AD"],
  ch: ["GU"],
  ce: ["RU"],
  ny: ["MW"],
  zh: ["CN", "SG", "TW"],
  "zh-Hans": ["CN", "SG"],
  "zh-Hant": ["TW", "HK", "MO"],
  cv: ["RU"],
  kw: ["GB"],
  co: ["FR"],
  cr: ["CA"],
  hr: ["HR", "BA"],
  cs: ["CZ"],
  da: ["DK", "GL"],
  dv: ["MV"],
  nl: ["NL", "BE", "SR", "CW", "SX", "BQ"],
  dz: ["BT"],
  en: ["US", "GB", "AU", "CA", "IE", "NZ", "ZA", "IN", "SG", "PH"],
  eo: [],
  et: ["EE"],
  ee: ["GH", "TG"],
  fo: ["FO"],
  fj: ["FJ"],
  fi: ["FI"],
  fr: [
    "FR",
    "BE",
    "BF",
    "BI",
    "CM",
    "CA",
    "CF",
    "TD",
    "KM",
    "CG",
    "CD",
    "CI",
    "DJ",
    "GQ",
    "GA",
    "GF",
    "GN",
    "GP",
    "LU",
    "MG",
    "ML",
    "MQ",
    "MC",
    "NE",
    "RW",
    "RE",
    "BL",
    "MF",
    "PM",
    "SN",
    "SC",
    "CH",
    "TG",
    "TN",
    "VU",
    "WF",
    "YT"
  ],
  ff: ["SN", "ML", "MR", "NE", "GN", "SL", "BF"],
  gl: ["ES"],
  gd: ["GB"],
  gv: ["GB"],
  ka: ["GE"],
  de: ["DE", "AT", "BE", "CH", "LI", "LU"],
  el: ["GR", "CY"],
  kl: ["GL"],
  gn: ["PY"],
  gu: ["IN"],
  ht: ["HT"],
  ha: ["NG", "NE", "GH"],
  he: ["IL"],
  hz: ["NA"],
  hi: ["IN"],
  ho: [],
  hu: ["HU"],
  is: ["IS"],
  io: [],
  ig: ["NG"],
  id: ["ID"],
  in: ["ID"],
  ia: [],
  ie: [],
  iu: ["CA"],
  ik: ["US"],
  ga: ["IE"],
  it: ["IT", "SM", "CH", "VA"],
  ja: ["JP"],
  jv: ["ID"],
  kn: ["IN"],
  kr: ["NE"],
  ks: ["IN", "PK"],
  kk: ["KZ"],
  km: ["KH"],
  ki: ["KE"],
  rw: ["RW"],
  rn: ["BI"],
  ky: ["KG"],
  kv: ["RU"],
  kg: ["CG"],
  ko: ["KR", "KP"],
  ku: ["IQ", "TR", "SY", "IR"],
  kj: ["AO"],
  lo: ["LA"],
  la: [],
  lv: ["LV"],
  li: ["BE", "NL"],
  ln: ["CG", "CD", "CF", "GA"],
  lt: ["LT"],
  lu: ["CD"],
  lg: ["UG"],
  lb: ["LU"],
  mk: ["MK"],
  mg: ["MG"],
  ms: ["MY", "BN", "SG"],
  ml: ["IN"],
  mt: ["MT"],
  mi: ["NZ"],
  mr: ["IN"],
  mh: ["MH"],
  mo: [],
  mn: ["MN"],
  na: ["NR"],
  nv: ["US"],
  ng: ["NA"],
  nd: ["ZW"],
  ne: ["NP"],
  no: ["NO"],
  nb: ["NO"],
  nn: ["NO"],
  ii: ["CN"],
  oc: ["FR"],
  oj: ["CA"],
  cu: [],
  or: ["IN"],
  om: ["ET", "KE"],
  os: ["GE", "RU"],
  pi: [],
  ps: ["AF"],
  fa: ["IR", "AF"],
  pl: ["PL"],
  pt: ["PT", "BR", "AO", "CV", "GW", "MO", "MZ", "ST", "TL"],
  pa: ["IN", "PK"],
  qu: ["PE", "BO", "EC"],
  rm: ["CH"],
  ro: ["RO", "MD"],
  ru: ["RU", "BY", "KZ", "KG", "TJ", "TM", "UA"],
  se: ["NO", "SE", "FI"],
  sm: ["WS"],
  sg: ["CF"],
  sa: ["IN"],
  sr: ["RS", "ME", "BA", "XK"],
  sh: ["RS", "HR", "BA", "ME"],
  st: ["LS", "ZA"],
  tn: ["BW", "ZA"],
  sn: ["ZW"],
  sd: ["PK"],
  si: ["LK"],
  ss: ["SZ", "ZA"],
  sk: ["SK"],
  sl: ["SI"],
  so: ["SO", "DJ", "ET"],
  nr: ["ZA"],
  es: [
    "ES",
    "AR",
    "BO",
    "CL",
    "CO",
    "CR",
    "CU",
    "DO",
    "EC",
    "SV",
    "GQ",
    "GT",
    "HN",
    "MX",
    "NI",
    "PA",
    "PY",
    "PE",
    "PR",
    "UY",
    "VE"
  ],
  su: ["ID"],
  sw: ["TZ", "KE", "UG", "RW", "CD"],
  sv: ["SE", "FI"],
  tl: ["PH"],
  ty: ["PF"],
  tg: ["TJ"],
  ta: ["IN", "LK", "SG", "MY"],
  tt: ["RU"],
  te: ["IN"],
  th: ["TH"],
  bo: ["CN", "IN"],
  ti: ["ET", "ER"],
  to: ["TO"],
  ts: ["ZA"],
  tr: ["TR", "CY"],
  tk: ["TM"],
  tw: ["GH"],
  ug: ["CN"],
  uk: ["UA"],
  ur: ["PK", "IN"],
  uz: ["UZ"],
  ve: ["ZA"],
  vi: ["VN"],
  vo: [],
  wa: ["BE"],
  cy: ["GB"],
  wo: ["SN"],
  fy: ["NL"],
  xh: ["ZA"],
  yi: ["IL"],
  ji: ["IL"],
  yo: ["NG"],
  za: ["CN"],
  zu: ["ZA"]
};

const allCodes = new Set(
  Object.entries(contriesPerLanguage).flatMap(([code, countries]) => {
    return [code, ...countries.map((countryCode) => `${code}-${countryCode}`)];
  })
);
const DELIMITERS = [".", "_", "-"];
function findLanguageCodeInFileName(fileName, customLanguageCodes, limited = false) {
  const nameWithoutExtension = fileName.replace(/\.[^/.]+$/, "");
  const corrected = nameWithoutExtension.replace("_", "-");
  if (popularLanguagesToDetect.has(corrected)) {
    return corrected;
  }
  const withoutStandardAdditions = nameWithoutExtension.replace("intl_", "").replace("intl.", "").replace("intl-", "").replace("messages_", "").replace("messages.", "").replace("messages-", "").replace("i18n_", "").replace("i18n.", "").replace("i18n-", "");
  if (popularLanguagesToDetect.has(withoutStandardAdditions)) {
    return withoutStandardAdditions;
  }
  if (limited) {
    return null;
  }
  for (const delimiter of DELIMITERS) {
    const parts = withoutStandardAdditions.split(delimiter);
    for (const part of parts) {
      const corrected2 = part.replace("_", "-");
      if (allCodes.has(corrected2)) {
        return corrected2;
      }
      if (customLanguageCodes.has(corrected2)) {
        return corrected2;
      }
    }
  }
  return null;
}

const keyDescriptionUploadFilename = "_descriptions.json";

const supportedExtensions = /* @__PURE__ */ new Set([
  "json",
  "arb",
  "po",
  "yml",
  "yaml",
  "neon"
]);
async function findTranslationFiles(fileAPI, basePath = ".", log = () => {
}) {
  const translationFiles = [];
  const { shouldIgnore } = await findIgnorePatterns(fileAPI, basePath);
  await walkDirectory(
    fileAPI,
    basePath,
    [],
    translationFiles,
    shouldIgnore,
    log
  );
  return translationFiles;
}
async function walkDirectory(fileAPI, basePath, currentPath, translationFiles, shouldIgnore, log) {
  const pattern = currentPath.length === 0 ? "**/*" : `${currentPath.join("/")}/**/*`;
  const allFiles = await fileAPI.glob(pattern, { cwd: basePath });
  const filesByDirectory = /* @__PURE__ */ new Map();
  const directories = /* @__PURE__ */ new Set();
  for (const filePath of allFiles) {
    if (shouldIgnore(filePath)) {
      log(`Ignoring ${filePath}`);
      continue;
    }
    const pathParts = filePath.split("/");
    const fileName = pathParts[pathParts.length - 1];
    if (fileName === keyDescriptionUploadFilename) continue;
    const directoryPath = pathParts.slice(0, -1).join("/");
    const extension = getFileExtension(fileName);
    if (extension && supportedExtensions.has(extension)) {
      if (!filesByDirectory.has(directoryPath)) {
        filesByDirectory.set(directoryPath, []);
      }
      filesByDirectory.get(directoryPath).push(filePath);
    }
    if (pathParts.length > 1) {
      directories.add(directoryPath);
    }
  }
  for (const [directoryPath, files] of filesByDirectory) {
    await processDirectoryFiles(
      fileAPI,
      basePath,
      directoryPath,
      files,
      translationFiles,
      log
    );
  }
}
async function processDirectoryFiles(fileAPI, basePath, directoryPath, files, translationFiles, log) {
  const pathParts = directoryPath ? directoryPath.split("/") : [];
  let isTranslationFolder = false;
  for (const filePath of files) {
    const fileName = filePath.split("/").pop();
    const extension = getFileExtension(fileName);
    if (!extension || !supportedExtensions.has(extension)) {
      continue;
    }
    const potentialLang = findLanguageCodeInFileName(fileName, /* @__PURE__ */ new Set(), true);
    if (potentialLang && popularLanguagesToDetect.has(potentialLang)) {
      const format = detectFormatFromExtension(fileName);
      if (format) {
        isTranslationFolder = true;
        await registerTranslationFile(
          fileAPI,
          basePath,
          filePath,
          fileName,
          potentialLang,
          format,
          translationFiles,
          log
        );
      }
    }
  }
  const directoryName = pathParts[pathParts.length - 1];
  if (directoryName) {
    const potentialLang = findLanguageCodeInFileName(
      directoryName,
      /* @__PURE__ */ new Set(),
      true
    );
    if (potentialLang && popularLanguagesToDetect.has(potentialLang)) {
      for (const filePath of files) {
        const fileName = filePath.split("/").pop();
        const extension = getFileExtension(fileName);
        if (extension && supportedExtensions.has(extension)) {
          const format = detectFormatFromExtension(fileName);
          if (format) {
            await registerTranslationFile(
              fileAPI,
              basePath,
              filePath,
              fileName,
              potentialLang,
              format,
              translationFiles,
              log
            );
          }
        }
      }
    }
  }
  if (isTranslationFolder) {
    for (const filePath of files) {
      const fileName = filePath.split("/").pop();
      const extension = getFileExtension(fileName);
      if (!extension || !supportedExtensions.has(extension)) {
        continue;
      }
      const potentialLang = findLanguageCodeInFileName(
        fileName,
        /* @__PURE__ */ new Set(),
        false
      );
      if (potentialLang && extension) {
        const format = detectFormatFromExtension(fileName);
        if (format) {
          const alreadyRegistered = translationFiles.some(
            (f) => f.path === filePath
          );
          if (!alreadyRegistered) {
            await registerTranslationFile(
              fileAPI,
              basePath,
              filePath,
              fileName,
              potentialLang,
              format,
              translationFiles,
              log
            );
          }
        }
      }
    }
  }
}
async function registerTranslationFile(fileAPI, basePath, filePath, fileName, language, format, translationFiles, log) {
  try {
    const fullPath = basePath === "." ? filePath : `${basePath}/${filePath}`;
    const content = await fileAPI.readFile(fullPath);
    translationFiles.push({
      path: filePath,
      detectedLanguageCode: language,
      content,
      name: fileName,
      format
    });
    log(`Found translation file: ${filePath} (${language})`);
  } catch (error) {
    log(`Failed to read translation file ${filePath}: ${error}`);
  }
}
function getFileExtension(fileName) {
  const parts = fileName.split(".");
  return parts.length > 1 ? parts.pop() : void 0;
}

function globSource(pattern) {
  const glob = pattern.split("/").map(
    (part) => picomatch.scan(part, { scanToEnd: true }).isExtglob ? part : part.replace(/(?<!\\)[()|]/g, "\\$&")
  ).join("/");
  return picomatch.makeRe(glob, {
    windows: false,
    literalBrackets: false,
    regex: false
  }).source;
}
function langFilePathToRegex(langFilePath) {
  return new RegExp(
    globSource(langFilePath).replace(
      "\\{\\{lang\\}\\}",
      "(?<lang>[a-zA-Z_-]+)"
    )
  );
}
function namespaceFilePathToRegex(namespaceFilePath) {
  return new RegExp(
    globSource(namespaceFilePath).replace("\\{\\{namespace\\}\\}", "(?<path>.+)").replace("\\{\\{source\\}\\}", "(?<path>.+)")
  );
}

var __defProp$1 = Object.defineProperty;
var __defNormalProp$1 = (obj, key, value) => key in obj ? __defProp$1(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField$1 = (obj, key, value) => __defNormalProp$1(obj, typeof key !== "symbol" ? key + "" : key, value);
async function gatherLocalFiles(translationFilesConfig, fileAPI, cwd) {
  const allFilesByPattern = {};
  const languagesInConfig = new AllLanguagesGatherer(translationFilesConfig);
  for (const fileConfig of translationFilesConfig) {
    if (fileConfig.transform) {
      continue;
    }
    const files = [];
    const pathPattern = fileConfig.path.replace(/^\.\//, "");
    const globPath = pathPattern.replace("{{lang}}", "*").replace("{{namespace}}", "**/*").replace("{{source}}", "**/*");
    const foundFilePaths = await fileAPI.glob(globPath, {
      cwd
    });
    const hasNamespace = pathPattern.includes("{{namespace}}");
    const hasSource = pathPattern.includes("{{source}}");
    if (hasNamespace && hasSource) {
      throw new Error(
        "Can't use both {{namespace}} and {{source}} placeholders"
      );
    }
    const namespaceRegex = hasNamespace || hasSource ? namespaceFilePathToRegex(pathPattern.replace("{{lang}}", "*")) : null;
    const langRegex = pathPattern.includes("{{lang}}") ? langFilePathToRegex(
      pathPattern.replace("{{namespace}}", "**/*").replace("{{source}}", "**/*")
    ) : null;
    for (const filePath of foundFilePaths) {
      if (filePath.split("/").pop() === keyDescriptionUploadFilename && filePath !== pathPattern) {
        continue;
      }
      let foundLang = null;
      if (langRegex) {
        const match = langRegex.exec(filePath);
        if (!match?.groups?.lang) {
          throw new Error(
            `Failed to match file path: ${filePath} with ${langRegex}`
          );
        }
        foundLang = match.groups.lang;
      }
      if (fileConfig.languages?.length === 1) {
        if (foundLang && foundLang !== fileConfig.languages[0]) {
          continue;
        }
        foundLang = fileConfig.languages[0];
      }
      if (foundLang && fileConfig.languages?.length && !fileConfig.languages?.includes(foundLang)) {
        if (!languagesInConfig.has(foundLang)) {
          console.warn(`Ignoring language '${foundLang}' in path ${filePath}`);
        }
        continue;
      }
      if (!foundLang) {
        throw new Error(
          `Failed to match lang for file: ${filePath} use either {{lang}} placeholder or define exactly one language`
        );
      }
      let namespace = "";
      let source = "";
      if (namespaceRegex) {
        const match = namespaceRegex.exec(filePath);
        if (!match?.groups?.path) {
          throw new Error(
            `Failed to match file path: ${filePath} with ${namespaceRegex}`
          );
        }
        if (hasNamespace) {
          namespace = match.groups.path;
        } else {
          source = match.groups.path;
        }
      }
      const resolvedNamespace = fileConfig.namespace ?? namespace;
      const remoteLang = fileConfig.mapLocalToRemote?.[foundLang] ?? foundLang;
      const fullPath = filePath;
      const text = await fileAPI.readFile(fullPath);
      const fileFormat = fileConfig.format;
      if (!fileFormat) {
        throw new Error(`File format not found`);
      }
      const res = {
        lang: remoteLang,
        path: filePath,
        content: text,
        pathTemplate: pathPattern,
        fileFormat,
        namespace: resolvedNamespace,
        source,
        usedOptions: fileConfig
      };
      files.push(res);
    }
    allFilesByPattern[pathPattern] = files;
  }
  return allFilesByPattern;
}
class AllLanguagesGatherer {
  constructor(translationFilesConfig) {
    __publicField$1(this, "translationFilesConfig", translationFilesConfig);
    __publicField$1(this, "allLanguagesInConfig", /* @__PURE__ */ new Set());
    for (const fileConfig of this.translationFilesConfig) {
      if (fileConfig.languages) {
        for (const lang of fileConfig.languages) {
          this.allLanguagesInConfig.add(lang);
        }
      }
    }
  }
  has(lang) {
    return this.allLanguagesInConfig.has(lang);
  }
}

function gatherServerKeys({
  allServerKeys,
  mergedKeysByKeyByNamespace,
  getLangCode,
  getFilePatternOrPath,
  mergedKeysInLocalOrder
}) {
  var _a;
  for (const serverKey of allServerKeys) {
    mergedKeysByKeyByNamespace[_a = serverKey.namespace] ?? (mergedKeysByKeyByNamespace[_a] = {});
    const mergedKeysByKey = mergedKeysByKeyByNamespace[serverKey.namespace];
    if (mergedKeysByKey[serverKey.key]) {
      mergedKeysByKey[serverKey.key].server = {
        id: serverKey.id,
        description: serverKey.description ?? void 0,
        namespace: serverKey.namespace,
        source: serverKey.source
      };
    } else {
      mergedKeysByKey[serverKey.key] = {
        key: serverKey.key,
        translations: mergedKeysByKey[serverKey.key]?.translations ?? {},
        server: {
          id: serverKey.id,
          description: serverKey.description ?? void 0,
          namespace: serverKey.namespace,
          source: serverKey.source
        }
      };
    }
    for (const translation of serverKey.translations) {
      const lang = getLangCode(translation.languageId);
      if (mergedKeysByKey[serverKey.key].translations[lang]) {
        mergedKeysByKey[serverKey.key].translations[lang].server = {
          id: translation.id,
          quality: translation.quality,
          currentValue: translation.currentVersion.value
        };
      } else {
        mergedKeysByKey[serverKey.key].translations[lang] = {
          server: {
            id: translation.id,
            quality: translation.quality,
            currentValue: translation.currentVersion.value
          }
        };
      }
      const pattern = getFilePatternOrPath({ lang });
      if (pattern) {
        const filePath = pattern.replace("{{lang}}", lang);
        mergedKeysInLocalOrder[filePath] ?? (mergedKeysInLocalOrder[filePath] = { lang, keys: [] });
        mergedKeysInLocalOrder[filePath].keys.push(
          mergedKeysByKey[serverKey.key]
        );
      }
    }
  }
}

function generateTranslationConfig(detectedFiles) {
  if (detectedFiles.length === 0) {
    return [
      {
        path: "locales/{{lang}}.json"
      }
    ];
  }
  const patternGroups = /* @__PURE__ */ new Map();
  for (const file of detectedFiles) {
    const pattern = extractPattern(file.path, file.detectedLanguageCode);
    if (!patternGroups.has(pattern)) {
      patternGroups.set(pattern, {
        languages: /* @__PURE__ */ new Set(),
        format: file.format,
        example: file.path
      });
    }
    const group = patternGroups.get(pattern);
    group.languages.add(file.detectedLanguageCode);
    if (!group.format) {
      group.format = file.format;
    }
  }
  const configs = [];
  for (const [pattern, group] of patternGroups) {
    const config = {
      path: pattern
    };
    if (group.languages.size > 1) {
      config.languages = Array.from(group.languages).sort();
    } else if (group.languages.size === 1) {
      config.languages = Array.from(group.languages);
    }
    if (group.format && !isFormatAutoDetectable(pattern, group.format)) {
      config.format = group.format;
    }
    configs.push(config);
  }
  return configs.length > 0 ? configs : [{ path: "locales/{{lang}}.json" }];
}
function replaceLangSegmentInFileName(fileName, languageCode) {
  const extMatch = fileName.match(/\.[^/.]+$/);
  const extension = extMatch ? extMatch[0] : "";
  const nameWithoutExtension = extension ? fileName.slice(0, -extension.length) : fileName;
  const escaped = languageCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "[-_]");
  const re = new RegExp(`(^|[._-])${escaped}($|[._-])`);
  if (!re.test(nameWithoutExtension)) {
    return null;
  }
  const replaced = nameWithoutExtension.replace(
    re,
    (_match, before, after) => `${before}{{lang}}${after}`
  );
  return replaced + extension;
}
function extractPattern(filePath, languageCode) {
  const pathParts = filePath.split("/");
  const fileName = pathParts[pathParts.length - 1];
  const replacedFileName = replaceLangSegmentInFileName(fileName, languageCode);
  if (replacedFileName !== null) {
    pathParts[pathParts.length - 1] = replacedFileName;
    return pathParts.join("/");
  }
  const languageIndex = pathParts.findIndex(
    (part) => part.replace(/_/g, "-") === languageCode
  );
  if (languageIndex !== -1) {
    pathParts[languageIndex] = "{{lang}}";
    return pathParts.join("/");
  }
  const fileNameParts = fileName.split(".");
  if (fileNameParts.length > 1) {
    const extension = fileNameParts.pop();
    const baseName = fileNameParts.join(".");
    pathParts[pathParts.length - 1] = `${baseName}.{{lang}}.${extension}`;
  } else {
    pathParts[pathParts.length - 1] = `{{lang}}.${fileName}`;
  }
  return pathParts.join("/");
}
function isFormatAutoDetectable(pattern, format) {
  const extension = pattern.split(".").pop();
  switch (format) {
    case "csv":
      return extension?.toLowerCase() === "csv";
    case "json":
      return extension === "json";
    case "yaml":
      return extension === "yml" || extension === "yaml";
    case "neon":
      return extension === "neon";
    case "flutterArb":
      return extension === "arb";
    case "po":
      return extension === "po";
    default:
      return false;
  }
}

// lib/v3/isZodErrorLike.ts
function isZodErrorLike(err) {
  return err instanceof Error && err.name === "ZodError" && "issues" in err && Array.isArray(err.issues);
}

// lib/v3/ValidationError.ts
var ValidationError = class extends Error {
  name;
  details;
  constructor(message, options) {
    super(message, options);
    this.name = "ZodValidationError";
    this.details = getIssuesFromErrorOptions(options);
  }
  toString() {
    return this.message;
  }
};
function getIssuesFromErrorOptions(options) {
  if (options) {
    const cause = options.cause;
    if (isZodErrorLike(cause)) {
      return cause.issues;
    }
  }
  return [];
}

// lib/utils/NonEmptyArray.ts
function isNonEmptyArray(value) {
  return value.length !== 0;
}

// lib/utils/stringify.ts
function stringifySymbol(symbol) {
  return symbol.description ?? "";
}

// lib/utils/joinPath.ts
var identifierRegex = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/u;
function joinPath(path) {
  if (path.length === 1) {
    let propertyKey = path[0];
    if (typeof propertyKey === "symbol") {
      propertyKey = stringifySymbol(propertyKey);
    }
    return propertyKey.toString() || '""';
  }
  return path.reduce((acc, propertyKey) => {
    if (typeof propertyKey === "number") {
      return acc + "[" + propertyKey.toString() + "]";
    }
    if (typeof propertyKey === "symbol") {
      propertyKey = stringifySymbol(propertyKey);
    }
    if (propertyKey.includes('"')) {
      return acc + '["' + escapeQuotes(propertyKey) + '"]';
    }
    if (!identifierRegex.test(propertyKey)) {
      return acc + '["' + propertyKey + '"]';
    }
    const separator = acc.length === 0 ? "" : ".";
    return acc + separator + propertyKey;
  }, "");
}
function escapeQuotes(str) {
  return str.replace(/"/g, '\\"');
}

// lib/v3/config.ts
var ISSUE_SEPARATOR = "; ";
var MAX_ISSUES_IN_MESSAGE = 99;
var PREFIX = "Validation error";
var PREFIX_SEPARATOR = ": ";
var UNION_SEPARATOR = ", or ";

// lib/v3/MessageBuilder.ts
function createMessageBuilder(props = {}) {
  const {
    issueSeparator = ISSUE_SEPARATOR,
    unionSeparator = UNION_SEPARATOR,
    prefixSeparator = PREFIX_SEPARATOR,
    prefix = PREFIX,
    includePath = true,
    maxIssuesInMessage = MAX_ISSUES_IN_MESSAGE
  } = props;
  return (issues) => {
    const message = issues.slice(0, maxIssuesInMessage).map(
      (issue) => getMessageFromZodIssue({
        issue,
        issueSeparator,
        unionSeparator,
        includePath
      })
    ).join(issueSeparator);
    return prefixMessage(message, prefix, prefixSeparator);
  };
}
function getMessageFromZodIssue(props) {
  const { issue, issueSeparator, unionSeparator, includePath } = props;
  if (issue.code === ZodIssueCode.invalid_union) {
    return issue.unionErrors.reduce((acc, zodError) => {
      const newIssues = zodError.issues.map(
        (issue2) => getMessageFromZodIssue({
          issue: issue2,
          issueSeparator,
          unionSeparator,
          includePath
        })
      ).join(issueSeparator);
      if (!acc.includes(newIssues)) {
        acc.push(newIssues);
      }
      return acc;
    }, []).join(unionSeparator);
  }
  if (issue.code === ZodIssueCode.invalid_arguments) {
    return [
      issue.message,
      ...issue.argumentsError.issues.map(
        (issue2) => getMessageFromZodIssue({
          issue: issue2,
          issueSeparator,
          unionSeparator,
          includePath
        })
      )
    ].join(issueSeparator);
  }
  if (issue.code === ZodIssueCode.invalid_return_type) {
    return [
      issue.message,
      ...issue.returnTypeError.issues.map(
        (issue2) => getMessageFromZodIssue({
          issue: issue2,
          issueSeparator,
          unionSeparator,
          includePath
        })
      )
    ].join(issueSeparator);
  }
  if (includePath && isNonEmptyArray(issue.path)) {
    if (issue.path.length === 1) {
      const identifier = issue.path[0];
      if (typeof identifier === "number") {
        return `${issue.message} at index ${identifier}`;
      }
    }
    return `${issue.message} at "${joinPath(issue.path)}"`;
  }
  return issue.message;
}
function prefixMessage(message, prefix, prefixSeparator) {
  if (prefix !== null) {
    if (message.length > 0) {
      return [prefix, message].join(prefixSeparator);
    }
    return prefix;
  }
  if (message.length > 0) {
    return message;
  }
  return PREFIX;
}
function fromZodErrorWithoutRuntimeCheck(zodError, options = {}) {
  const zodIssues = zodError.errors;
  let message;
  if (isNonEmptyArray(zodIssues)) {
    const messageBuilder = createMessageBuilderFromOptions2(options);
    message = messageBuilder(zodIssues);
  } else {
    message = zodError.message;
  }
  return new ValidationError(message, { cause: zodError });
}
function createMessageBuilderFromOptions2(options) {
  if ("messageBuilder" in options) {
    return options.messageBuilder;
  }
  return createMessageBuilder(options);
}

// lib/v3/toValidationError.ts
var toValidationError = (options = {}) => (err) => {
  if (isZodErrorLike(err)) {
    return fromZodErrorWithoutRuntimeCheck(err, options);
  }
  if (err instanceof Error) {
    return new ValidationError(err.message, { cause: err });
  }
  return new ValidationError("Unknown error");
};

// lib/v3/fromError.ts
function fromError(err, options = {}) {
  return toValidationError(options)(err);
}

async function loadConfigFile(fileAPI) {
  const configFiles = ["babli.json", "babli.yml", "babli.yaml"];
  let obj;
  for (const file of configFiles) {
    if (await fileAPI.fileExists(file)) {
      const content = await fileAPI.readFile(file);
      obj = file.endsWith(".json") ? JSON.parse(content) : parse(content);
      break;
    }
  }
  if (!obj) {
    return null;
  }
  try {
    return parseAndExtendCliConfig(obj);
  } catch (err) {
    console.error(
      "Failed to parse config file (babli.json, babli.yml, or babli.yaml)"
    );
    console.error(fromError(err).message);
    throw err;
  }
}
function parseAndExtendCliConfig(obj) {
  const parsed = zConfigFileInput.parse(obj);
  return {
    ...parsed,
    translationFiles: parsed.translationFiles.map(
      (file) => {
        const normalizedFile = {
          ...file,
          path: toPosixPath(file.path),
          ...file.transform ? { transform: toPosixPath(file.transform) } : {}
        };
        validateTranslationFileConfig(normalizedFile);
        const mods = {};
        if ("languages" in normalizedFile) {
          mods.languages = normalizedFile.languages;
        } else if ("language" in normalizedFile && normalizedFile.language) {
          mods.languages = [normalizedFile.language];
        }
        if (!normalizedFile.transform && !mods.format) {
          mods.format = detectFormatFromExtension(normalizedFile.path);
        }
        return { ...normalizedFile, ...mods };
      }
    )
  };
}
function toPosixPath(p) {
  return p.replace(/\\/g, "/");
}
function validateTranslationFileConfig(file) {
  if (file.namespace && file.path.includes("{{namespace}}")) {
    throw new Error(
      `Cannot use both "namespace" and "{{namespace}}" placeholder in path "${file.path}"`
    );
  }
  if (file.transform) {
    if (file.path.includes("{{lang}}")) {
      throw new Error(
        `Transform entries cannot use "{{lang}}" placeholder in path "${file.path}". The transform handles all languages in a single file.`
      );
    }
    if (!file.namespace) {
      throw new Error(
        `Transform entries require an explicit "namespace" for path "${file.path}"`
      );
    }
  }
}

function makeGetLangCode(languages) {
  const langById = languages.reduce(
    (acc, lang) => {
      acc[lang.id] = lang.code;
      return acc;
    },
    {}
  );
  function getLangCode(id) {
    const code = langById[id];
    if (!code) {
      throw new Error(`Language not found: ${id}`);
    }
    return code;
  }
  return getLangCode;
}

function generateCsv(keys, fileOptions) {
  const data = keys.filter(
    ([, translation]) => translation.value != null || fileOptions.pullWithEmptyValues
  ).map(([key, translation]) => [key, translation.value ?? ""]);
  return Papa.unparse({ fields: ["key", "value"], data });
}

function generateFlutterArb(keys, localeCode) {
  const arbStructure = {};
  arbStructure["@@locale"] = localeCode;
  for (const [key, value] of keys) {
    arbStructure[key] = value.value;
    if (value.description) {
      arbStructure[`@${key}`] = {
        // description: value.description,
        ...value.meta ?? {}
      };
      arbStructure[`@${key}`].description = value.description;
    }
  }
  return JSON.stringify(arbStructure, null, 2);
}

function assertNoNestedKeyCollisions(keys) {
  const names = new Set(keys);
  for (const key of keys) {
    const parts = key.split(".");
    while (parts.length > 1) {
      parts.pop();
      const parent = parts.join(".");
      if (names.has(parent)) {
        throw new Error(
          `Keys "${parent}" and "${key}" cannot share nested translation output. Choose different keys or configure nested: false.`
        );
      }
    }
  }
}

function makeFlatObject(keys) {
  const flat = {};
  for (const [key, value] of keys) {
    flat[key] = value.value;
  }
  return flat;
}
function makeNestedObject(keys) {
  assertNoNestedKeyCollisions([...keys].map(([key]) => key));
  const nested = {};
  for (const [key, value] of keys) {
    const parts = key.split(".");
    let current = nested;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!current[part]) {
        current[part] = {};
      }
      current = current[part];
    }
    current[parts[parts.length - 1]] = value.value;
  }
  return nested;
}

function generateJson(keys, localeCode, fileOptions) {
  let jsonObject = fileOptions.nested ? makeNestedObject(keys) : makeFlatObject(keys);
  if (fileOptions.topLevelLanguageCode) {
    jsonObject = {
      [localeCode]: jsonObject
    };
  }
  return JSON.stringify(jsonObject, null, 2);
}

function generatePO(keys, localeCode) {
  const po = new PO();
  po.headers = {
    "Content-Type": "text/plain; charset=UTF-8",
    Language: localeCode
  };
  for (const [key, value] of keys) {
    const item = new PO.Item();
    if (key.includes("::")) {
      const [baseKey, pluralForm] = key.split("::");
      if (!baseKey) {
        continue;
      }
      let existingItem = po.items.find(
        (i) => i.msgid === baseKey && i.msgid_plural
      );
      if (!existingItem) {
        existingItem = new PO.Item();
        existingItem.msgid = baseKey;
        existingItem.msgid_plural = `${baseKey}s`;
        existingItem.msgstr = ["", "", "", "", "", ""];
        po.items.push(existingItem);
      }
      const pluralIndex = [
        "zero",
        "one",
        "two",
        "few",
        "many",
        "other"
      ].indexOf(pluralForm ?? "");
      if (pluralIndex >= 0 && value.value) {
        existingItem.msgstr[pluralIndex] = value.value;
      }
    } else {
      item.msgid = key;
      item.msgstr = [value.value ?? ""];
      if (value.description) {
        item.comments = [value.description];
      }
      if (value.meta?.msgctxt) {
        item.msgctxt = value.meta.msgctxt;
      }
      if (value.meta?.references) {
        item.references = value.meta.references;
      }
      if (value.meta?.extractedComments) {
        item.extractedComments = value.meta.extractedComments;
      }
      if (value.meta?.flags) {
        item.flags = value.meta.flags;
      }
      po.items.push(item);
    }
  }
  return po.toString();
}

function generateYaml(keys, localeCode, fileOptions) {
  let yamlObject = fileOptions.nested ? makeNestedObject(keys) : makeFlatObject(keys);
  if (fileOptions.topLevelLanguageCode) {
    yamlObject = {
      [localeCode]: yamlObject
    };
  }
  return stringify(yamlObject, {
    version: "1.1",
    nullStr: "",
    singleQuote: true,
    lineWidth: fileOptions.yaml.lineWidth ?? 80
  });
}

function generateTranslationFile(keys, format, localeCode, fileOptions) {
  switch (format) {
    case "csv":
      return generateCsv(keys, fileOptions);
    case "json":
      return generateJson(keys, localeCode, fileOptions);
    case "yaml":
      return generateYaml(keys, localeCode, fileOptions);
    case "neon":
      return generateYaml(keys, localeCode, fileOptions);
    case "flutterArb":
      return generateFlutterArb(keys, localeCode);
    case "typescript":
      throw new Error("Not implemented");
    case "po":
      return generatePO(keys, localeCode);
  }
}

function normalizePullPath(path) {
  return path.normalize("NFC").toLowerCase();
}

function assertNoPullPathCollisions(files) {
  const paths = /* @__PURE__ */ new Map();
  for (const [path, content] of Object.entries(files)) {
    if (content === null) continue;
    const normalized = normalizePullPath(path);
    const previous = paths.get(normalized);
    if (previous !== void 0 && previous !== path) {
      throw new Error(
        `Translation paths "${previous}" and "${path}" differ only by case or Unicode normalization. Use distinct destination paths.`
      );
    }
    paths.set(normalized, path);
  }
}

function invertMap(map) {
  if (!map) return {};
  return Object.fromEntries(
    Object.entries(map).map(([local, remote]) => [remote, local])
  );
}

function resolveTranslationPath(config, state, language) {
  if (config.namespace !== void 0 ? state.namespace !== config.namespace : !config.path.includes("{{namespace}}") && state.namespace !== "")
    return null;
  let path = config.path.replace(/^\.\//, "");
  for (const [name, value] of [
    ["lang", language],
    ["namespace", state.namespace],
    ["source", state.source]
  ]) {
    if (name === void 0 || value === void 0 || !path.includes(`{{${name}}}`))
      continue;
    if (!value.trim()) return null;
    if (/[\\\u0000-\u001f*?\[\]{}]/.test(value) || /^[a-z]:/i.test(value) || value.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new Error(
        `Invalid ${name} substitution ${JSON.stringify(value)} for ${config.path}`
      );
    }
    path = path.replaceAll(`{{${name}}}`, () => value);
  }
  return path;
}

const KEY = 0;
const VALUE = 1;
function sortKeys({
  sortBy,
  keys
}) {
  if (sortBy === "original") {
    return keys;
  }
  if (sortBy === "key") {
    return keys.sort((a, b) => a[KEY].localeCompare(b[KEY]));
  }
  if (sortBy === "value") {
    return keys.sort((a, b) => {
      const aValue = a[VALUE].value ?? "";
      const bValue = b[VALUE].value ?? "";
      return aValue.localeCompare(bValue);
    });
  }
  return keys;
}

async function prepareFilesToPull({
  mergedKeysInLocalOrder,
  mergedKeysByKeyByNamespace,
  translationFilesConfig,
  allLanguages,
  emptyValueString,
  selectedKeys,
  allFilesByPattern,
  keepLocalOnly
}) {
  const files = /* @__PURE__ */ new Map();
  const serverKeys = Object.values(mergedKeysByKeyByNamespace).flatMap(
    Object.values
  );
  const useServer = (key) => !selectedKeys || key.server !== void 0 && selectedKeys.has(getComparisonKey(key));
  const countedPaths = /* @__PURE__ */ new Set();
  const localLanguageFor = (config, remoteLanguage) => {
    const remoteToLocal = invertMap(config.mapLocalToRemote);
    const languages = config.languages ?? allLanguages.map(
      (language) => remoteToLocal[language.code] ?? language.code
    );
    for (const localLanguage of languages) {
      if ((config.mapLocalToRemote?.[localLanguage] ?? localLanguage) === remoteLanguage)
        return localLanguage;
    }
    return null;
  };
  const destinationsFor = (key, remoteLanguage, current) => {
    if (!key.server || !useServer(key)) return [];
    const state = {
      key: key.key,
      namespace: key.server.namespace,
      source: key.server.source
    };
    const paths = [];
    for (const candidate of translationFilesConfig) {
      if (candidate.transform) continue;
      const language = candidate === current.config ? current.localLanguage : localLanguageFor(candidate, remoteLanguage);
      if (language === null) continue;
      const path = resolveTranslationPath(candidate, state, language);
      if (path !== null) paths.push(path);
    }
    return paths;
  };
  for (const config of translationFilesConfig) {
    if (config.transform) continue;
    const localFiles = allFilesByPattern[config.path.replace(/^\.\//, "")] ?? [];
    const remoteToLocal = invertMap(config.mapLocalToRemote);
    const languages = config.languages ?? allLanguages.map(
      (language) => remoteToLocal[language.code] ?? language.code
    );
    for (const localLanguage of languages) {
      const remoteLanguage = config.mapLocalToRemote?.[localLanguage] ?? localLanguage;
      const ensureFile = (path) => {
        let file = files.get(path);
        if (!file) {
          file = {
            config,
            language: remoteLanguage,
            keys: /* @__PURE__ */ new Map(),
            localOnly: [],
            relocated: false,
            serverWrote: false
          };
          files.set(path, file);
        }
        return file;
      };
      for (const localFile of localFiles.filter(
        (file) => file.lang === remoteLanguage
      )) {
        if (countedPaths.has(localFile.path)) continue;
        countedPaths.add(localFile.path);
        const originalKeys = mergedKeysInLocalOrder[localFile.path]?.keys ?? [];
        const output = ensureFile(localFile.path);
        for (const key of originalKeys) {
          const destinations = destinationsFor(key, remoteLanguage, {
            config,
            localLanguage
          });
          if (destinations.includes(localFile.path)) continue;
          if (destinations.length > 0) {
            output.relocated = true;
            continue;
          }
          if (!key.server && !selectedKeys && !keepLocalOnly) {
            output.localOnly.push(key);
            continue;
          }
          const value = key.translations[remoteLanguage]?.local?.value;
          if (value != null || config.pullWithEmptyValues) {
            output.keys.set(key.key, {
              value: value ?? emptyValueString,
              description: key.local?.description,
              meta: key.local?.meta ?? {}
            });
          }
        }
      }
      for (const key of serverKeys) {
        if (!key.server || !useServer(key)) continue;
        const path = resolveTranslationPath(
          config,
          { key: key.key, ...key.server },
          localLanguage
        );
        if (path === null) continue;
        const translation = key.translations[remoteLanguage]?.server;
        const value = translation?.currentValue;
        if (value === void 0 && !config.pullWithEmptyValues) continue;
        const output = ensureFile(path);
        output.serverWrote = true;
        output.keys.set(key.key, {
          value: value ?? emptyValueString,
          description: key.server.description,
          meta: key.local?.meta ?? {}
        });
      }
    }
  }
  const result = {};
  const removed = /* @__PURE__ */ new Map();
  for (const [path, file] of files) {
    if (!file.serverWrote && !file.relocated && file.localOnly.length === 0)
      continue;
    for (const key of file.localOnly) {
      const entry = removed.get(getComparisonKey(key)) ?? {
        key: key.key,
        namespace: key.local?.namespace ?? "",
        paths: []
      };
      entry.paths.push(path);
      removed.set(getComparisonKey(key), entry);
    }
    const placementPattern = file.config.path.includes("{{source}}") || file.config.path.includes("{{namespace}}");
    if (file.keys.size === 0 && placementPattern) {
      result[path] = null;
      continue;
    }
    const format = file.config.format;
    if (!format) throw new Error(`Could not determine file format for ${path}`);
    const ordered = /* @__PURE__ */ new Map();
    for (const key of mergedKeysInLocalOrder[path]?.keys ?? []) {
      const value = file.keys.get(key.key);
      if (value) ordered.set(key.key, value);
    }
    for (const [key, value] of file.keys) ordered.set(key, value);
    result[path] = generateTranslationFile(
      sortKeys({ sortBy: file.config.sortBy, keys: [...ordered] }),
      format,
      file.language,
      file.config
    );
  }
  assertNoPullPathCollisions(result);
  return { files: result, removedKeys: [...removed.values()] };
}

function boldInfo(text) {
  console.info(Bold + text + Reset);
}
function greenInfo(text) {
  console.info(FgGreen + text + Reset);
}

function isDoubleWidth(code) {
  return code >= 4352 && code <= 4447 || code >= 11904 && code <= 12350 || code >= 12352 && code <= 13247 || code >= 13312 && code <= 19903 || code >= 19968 && code <= 42191 || code >= 43360 && code <= 43388 || code >= 44032 && code <= 55203 || code >= 63744 && code <= 64255 || code >= 65072 && code <= 65135 || code >= 65281 && code <= 65376 || code >= 65504 && code <= 65510 || code >= 131072 && code <= 196605 || code >= 196608 && code <= 262141;
}
function visualWidth(str) {
  let width = 0;
  for (const char of str) {
    const code = char.codePointAt(0);
    if (code === void 0) continue;
    width += isDoubleWidth(code) ? 2 : 1;
  }
  return width;
}
function truncateToWidth(text, maxWidth) {
  let width = 0;
  let i = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === void 0) break;
    const charWidth = isDoubleWidth(code) ? 2 : 1;
    if (width + charWidth > maxWidth - 1) {
      return text.slice(0, i) + "\u2026";
    }
    width += charWidth;
    i += char.length;
  }
  return text;
}
function displayValue(val) {
  return val === "" ? '""' : val;
}
function collectTranslations(key, options) {
  const entries = [];
  const keyId = key.server?.id;
  for (const [lang, t] of Object.entries(key.translations)) {
    const localVal = t.local?.value;
    const serverVal = t.server?.currentValue;
    const hasLocal = localVal != null;
    const hasServer = serverVal != null;
    const score = keyId && options.scores ? options.scores.get(`${keyId}:${lang}`) : void 0;
    if (hasLocal && hasServer && localVal === serverVal) {
      if (options.onlyChanges) continue;
      entries.push({ lang, value: displayValue(localVal), score });
    } else if (options.showDiff && hasLocal && hasServer) {
      entries.push({ lang, value: `${displayValue(serverVal)} \u2192 ${displayValue(localVal)}`, score });
    } else if (hasLocal) {
      entries.push({ lang, value: displayValue(localVal), score });
    } else if (hasServer) {
      entries.push({ lang, value: displayValue(serverVal), score });
    }
  }
  return entries;
}
function getNamespace(key) {
  return key.local?.namespace ?? key.server?.namespace ?? "";
}
const KEY_INDENT = 4;
const COL_GAP = 2;
const MIN_COL_WIDTH = 20;
const MAX_KEY_WIDTH = 30;
function keyLabelFor(key) {
  return key.length > MAX_KEY_WIDTH ? `${key.slice(0, MAX_KEY_WIDTH - 1)}\u2026` : key;
}
function renderKeyCard(key, termWidth, options) {
  const translations = collectTranslations(key, {
    showDiff: options?.showDiff,
    onlyChanges: options?.onlyChanges,
    scores: options?.scores
  });
  const keyLabel = keyLabelFor(key.key);
  const namespace = getNamespace(key);
  if (translations.length === 0) {
    const lines2 = [`${" ".repeat(KEY_INDENT)}${Bold}${keyLabel}${Reset}`];
    if (namespace) {
      lines2.push(`${" ".repeat(KEY_INDENT)}${Dim}${namespace}${Reset}`);
    }
    return lines2.join("\n");
  }
  const keyColWidth = options?.fixedKeyColWidth ?? keyLabel.length + COL_GAP;
  const availableWidth = termWidth - KEY_INDENT - keyColWidth;
  const maxCols = Math.max(1, Math.floor(availableWidth / MIN_COL_WIDTH));
  const numCols = Math.min(maxCols, translations.length);
  const actualColWidth = Math.floor(availableWidth / numCols);
  const lines = [];
  const padding = " ".repeat(KEY_INDENT);
  const keyPadding = " ".repeat(KEY_INDENT + keyColWidth);
  for (let i = 0; i < translations.length; i += numCols) {
    const row = translations.slice(i, i + numCols);
    const cells = row.map(({ lang, value, score }) => {
      const langPrefix = `${lang}: `;
      const langPrefixWidth = visualWidth(langPrefix);
      const scoreStr = score != null ? ` (${score})` : "";
      const scoreVisibleWidth = score != null ? scoreStr.length : 0;
      const maxValWidth = actualColWidth - langPrefixWidth - scoreVisibleWidth - COL_GAP;
      const truncated = truncateToWidth(value, Math.max(5, maxValWidth));
      const scoreColored = score != null ? ` ${score >= 80 ? FgGreen : FgYellow}(${score})${Reset}` : "";
      const cell = `${Dim}${lang}:${Reset} ${truncated}${scoreColored}`;
      const cellVisibleWidth = langPrefixWidth + visualWidth(truncated) + scoreVisibleWidth;
      const pad = Math.max(0, actualColWidth - cellVisibleWidth);
      return cell + " ".repeat(pad);
    });
    const lineContent = cells.join("");
    if (i === 0) {
      const keyStr = `${Bold}${keyLabel}${Reset}`;
      const keyPad = " ".repeat(Math.max(0, keyColWidth - keyLabel.length));
      lines.push(`${padding}${keyStr}${keyPad}${lineContent}`);
    } else {
      lines.push(`${keyPadding}${lineContent}`);
    }
  }
  if (namespace) {
    lines.splice(1, 0, `${padding}${Dim}${namespace}${Reset}`);
  }
  return lines.join("\n");
}
function renderKeyCards(keys, termWidth, options) {
  const limit = options?.limit ?? 10;
  const visible = keys.slice(0, limit);
  const hiddenCount = Math.max(0, keys.length - limit);
  const maxKeyLen = Math.min(
    MAX_KEY_WIDTH,
    Math.max(...visible.map((k) => keyLabelFor(k.key).length))
  );
  const fixedKeyColWidth = maxKeyLen + COL_GAP;
  const cards = visible.map(
    (k) => renderKeyCard(k, termWidth, {
      showDiff: options?.showDiff,
      onlyChanges: options?.onlyChanges,
      fixedKeyColWidth,
      scores: options?.scores
    })
  );
  return { text: cards.join("\n\n"), hiddenCount };
}

async function showAllPrompt(hiddenCount, allText, prompt) {
  if (hiddenCount <= 0) return;
  const answer = await prompt.select({
    message: `${Dim}... ${hiddenCount} more keys${Reset}`,
    choices: [
      { name: "Continue", value: "continue", description: "" },
      { name: "Show all", value: "show-all", description: "" }
    ]
  });
  if (answer === "show-all") {
    console.info(allText);
  }
}
async function push(comparison, pushToServer, projectInfo, appHost, prompt, exit, options) {
  const {
    missingLanguagesOnServer,
    missingKeysOnServer,
    missingTranslationsOnServerPerLanguage,
    differentTranslationsLanguage
  } = comparison;
  const termWidth = process.stdout.columns ?? 80;
  const keysToRemove = comparison.keysToRemove ?? [];
  if (keysToRemove.length > 0 && !options?.quiet) {
    console.info(`
${keysToRemove.length} server-only keys will be archived:`);
    for (const key of keysToRemove.slice(0, 10)) {
      console.info(`    ${formatNamespacedKey(key)}`);
    }
    if (keysToRemove.length > 10) {
      console.info(`    ... and ${keysToRemove.length - 10} more`);
    }
  }
  if (options?.filterSummary && !options.quiet) {
    const { pushed, withheld, patterns } = options.filterSummary;
    console.info(
      `${Dim}Filtered by ${patterns}: ${pushed} key(s) selected, ${withheld} other local change(s) NOT pushed${Reset}`
    );
  }
  const langs = [...missingLanguagesOnServer];
  if (langs.length > 0) {
    greenInfo(`${langs.length} new languages will be pushed:`);
    console.info(`    ${langs.join(", ")}`);
    const answer = await prompt.confirm({ message: "Continue?" });
    if (!answer) {
      console.info("Aborting");
      exit();
    }
  }
  const newKeys = Object.values(missingKeysOnServer);
  if (newKeys.length > 0) {
    greenInfo(`
${Bold}${newKeys.length} new keys:${Reset}`);
    const { text, hiddenCount } = renderKeyCards(newKeys, termWidth);
    console.info(text);
    const allResult = renderKeyCards(newKeys, termWidth, {
      limit: newKeys.length
    });
    await showAllPrompt(hiddenCount, allResult.text, prompt);
    const answer2 = await prompt.confirm({ message: "Continue?" });
    if (!answer2) {
      console.info("Aborting");
      exit();
    }
  }
  const newKeyNames = new Set(
    Object.values(missingKeysOnServer).map((key) => getComparisonKey(key))
  );
  const seen = /* @__PURE__ */ new Set();
  const translationKeys = Object.values(missingTranslationsOnServerPerLanguage).flat().filter((k) => {
    const comparisonKey = getComparisonKey(k);
    if (newKeyNames.has(comparisonKey) || seen.has(comparisonKey))
      return false;
    seen.add(comparisonKey);
    return true;
  });
  if (translationKeys.length > 0) {
    const langCount = Object.keys(
      missingTranslationsOnServerPerLanguage
    ).length;
    greenInfo(
      `
${Bold}${translationKeys.length} missing translations across ${langCount} languages:${Reset}`
    );
    const { text, hiddenCount } = renderKeyCards(translationKeys, termWidth, {
      onlyChanges: true
    });
    console.info(text);
    const allResult = renderKeyCards(translationKeys, termWidth, {
      limit: translationKeys.length,
      onlyChanges: true
    });
    await showAllPrompt(hiddenCount, allResult.text, prompt);
    const answer3 = await prompt.confirm({ message: "Continue?" });
    if (!answer3) {
      console.info("Aborting");
      exit();
    }
  }
  const conflicts = Object.entries(differentTranslationsLanguage).flatMap(
    ([lang, keys]) => keys.map((key) => ({ lang, key }))
  );
  if (conflicts.length > 0) {
    greenInfo(`${conflicts.length} conflicting translations found`);
    let sticky = options?.conflictResolution;
    if (!sticky) {
      const choice = await prompt.select({
        message: "How to resolve conflicts?",
        choices: [
          { name: "Review each", value: "each", description: "" },
          {
            name: "Use local for ALL (overwrite server)",
            value: "local",
            description: ""
          },
          {
            name: "Use server for ALL (discard local changes)",
            value: "server",
            description: ""
          }
        ]
      });
      if (choice === "local" || choice === "server") sticky = choice;
    }
    for (const { lang, key } of conflicts) {
      const local = key.translations[lang]?.local;
      const server = key.translations[lang]?.server;
      if (!local || !server) {
        throw new Error(
          `Expected both local and server translation for key "${key.key}" lang "${lang}"`
        );
      }
      let answer = sticky;
      if (!answer) {
        boldInfo(`

Different translations were found on server and local:`);
        console.info(`Key: ${key.key}`);
        console.info(`Language: ${lang}`);
        console.info(`${FgBlue}Local:${Reset} ${local.value}`);
        console.info(`${FgBlue}Server:${Reset} ${server.currentValue}`);
        const selected = await prompt.select({
          message: "Select version to push",
          choices: [
            {
              name: "local (overwrite the server)",
              value: "local",
              description: `translations for ${lang}: ${local.value}`
            },
            {
              name: "server (keep the original)",
              value: "server",
              description: `translations for ${lang}: ${server.currentValue}`
            },
            {
              name: "local for ALL remaining",
              value: "local-all",
              description: ""
            },
            {
              name: "server for ALL remaining",
              value: "server-all",
              description: ""
            }
          ]
        });
        if (selected === "local-all") {
          sticky = "local";
          answer = "local";
        } else if (selected === "server-all") {
          sticky = "server";
          answer = "server";
        } else {
          answer = selected === "server" ? "server" : "local";
        }
      }
      if (answer === "server") {
        delete key.translations[lang]?.local;
      }
    }
  }
  const answer4 = await prompt.confirm({ message: "Ready to push?" });
  if (!answer4) {
    console.info("Aborting");
    exit();
  }
  if (!options?.quiet) {
    console.info(`
  ${Dim}Pushing...${Reset}`);
  }
  const result = await pushToServer(
    buildPushPayload(projectInfo.id, comparison)
  );
  if (!options?.quiet) {
    console.info(`  ${FgGreen}\u2713 Push complete${Reset}
`);
    console.info(
      `  ${Dim}Project:${Reset}   ${FgBlue}${appHost}/app/project/${projectInfo.id}${Reset}`
    );
    console.info(
      `  ${Dim}Translate:${Reset} ${FgBlue}${appHost}/app/project/${projectInfo.id}/translate${Reset}
`
    );
  }
  return result;
}

function filterRecord(record, selectedKeys) {
  const result = {};
  for (const [comparisonKey, key] of Object.entries(record)) {
    if (selectedKeys.has(getComparisonKey(key))) {
      result[comparisonKey] = key;
    }
  }
  return result;
}
function filterPerLanguage(perLanguage, selectedKeys) {
  const result = {};
  for (const [lang, keys] of Object.entries(perLanguage)) {
    const kept = keys.filter((key) => selectedKeys.has(getComparisonKey(key)));
    if (kept.length > 0) result[lang] = kept;
  }
  return result;
}
function filterComparisonBySelectedKeys(comparison, selectedKeys) {
  const missingKeysOnServer = filterRecord(
    comparison.missingKeysOnServer,
    selectedKeys
  );
  const missingOrDifferentKeysOnServer = filterRecord(
    comparison.missingOrDifferentKeysOnServer,
    selectedKeys
  );
  const missingKeysOnLocal = filterRecord(
    comparison.missingKeysOnLocal,
    selectedKeys
  );
  const missingTranslationsOnServerPerLanguage = filterPerLanguage(
    comparison.missingTranslationsOnServerPerLanguage,
    selectedKeys
  );
  const missingTranslationsOnLocalPerLanguage = filterPerLanguage(
    comparison.missingTranslationsOnLocalPerLanguage,
    selectedKeys
  );
  const differentTranslationsLanguage = filterPerLanguage(
    comparison.differentTranslationsLanguage,
    selectedKeys
  );
  const languagesInSelection = /* @__PURE__ */ new Set();
  for (const key of Object.values(missingOrDifferentKeysOnServer)) {
    for (const [lang, translation] of Object.entries(key.translations)) {
      if (translation?.local?.value != void 0)
        languagesInSelection.add(lang);
    }
  }
  const missingLanguagesOnServer = new Set(
    [...comparison.missingLanguagesOnServer].filter(
      (lang) => languagesInSelection.has(lang)
    )
  );
  const keysToRemove = comparison.keysToRemove?.filter(
    (key) => selectedKeys.has(getComparisonKey(key))
  );
  const needPush = (keysToRemove?.length ?? 0) > 0 || Object.keys(missingKeysOnServer).length > 0 || Object.keys(missingTranslationsOnServerPerLanguage).length > 0 || Object.keys(differentTranslationsLanguage).length > 0 || missingLanguagesOnServer.size > 0;
  const needPull = Object.keys(missingKeysOnLocal).length > 0 || Object.keys(missingTranslationsOnLocalPerLanguage).length > 0;
  return {
    needPull,
    needPush,
    missingLanguagesOnServer,
    missingKeysOnServer,
    missingTranslationsOnServerPerLanguage,
    differentTranslationsLanguage,
    missingKeysOnLocal,
    missingTranslationsOnLocalPerLanguage,
    missingOrDifferentKeysOnServer,
    keysToRemove
  };
}

async function applyPullPlan(files, writeFile, removeFile) {
  assertNoPullPathCollisions(files);
  const written = /* @__PURE__ */ new Set();
  for (const [file, content] of Object.entries(files)) {
    if (content !== null) {
      await writeFile(file, content);
      written.add(normalizePullPath(file));
    }
  }
  for (const [file, content] of Object.entries(files)) {
    if (content === null && !written.has(normalizePullPath(file))) {
      await removeFile(file);
    }
  }
}

function computePullResult(input) {
  const result = {
    addedTranslations: [],
    updatedTranslations: [],
    removedTranslations: [],
    remainingMissingTranslations: [],
    removedKeys: input.removedKeys,
    changedFiles: input.changedFiles
  };
  const namespaces = /* @__PURE__ */ new Set([
    ...Object.keys(input.before),
    ...Object.keys(input.after)
  ]);
  for (const namespace of namespaces) {
    const before = input.before[namespace] ?? {};
    const after = input.after[namespace] ?? {};
    for (const key of /* @__PURE__ */ new Set([
      ...Object.keys(before),
      ...Object.keys(after)
    ])) {
      const original = before[key];
      const pulled = after[key];
      const languages = /* @__PURE__ */ new Set([
        ...Object.keys(original?.translations ?? {}),
        ...Object.keys(pulled?.translations ?? {})
      ]);
      for (const language of languages) {
        const previous = original?.translations[language]?.local?.value;
        const current = pulled?.translations[language]?.local?.value;
        const translation = { key, namespace, language };
        if (previous == null && current != null)
          result.addedTranslations.push(translation);
        else if (previous != null && current == null)
          result.removedTranslations.push(translation);
        else if (previous !== current && current != null)
          result.updatedTranslations.push(translation);
      }
      if (!original?.server || input.selectedKeys && !input.selectedKeys.has(getComparisonKey({ key, namespace })))
        continue;
      const expectedLanguages = /* @__PURE__ */ new Set();
      for (const config of input.translationFilesConfig) {
        const remoteToLocal = invertMap(config.mapLocalToRemote);
        const localLanguages = config.languages ?? input.languages.map(
          (language) => remoteToLocal[language] ?? language
        );
        for (const localLanguage of localLanguages) {
          const matches = config.transform ? config.namespace === namespace : resolveTranslationPath(
            config,
            { ...original.server },
            localLanguage
          ) !== null;
          if (matches)
            expectedLanguages.add(
              config.mapLocalToRemote?.[localLanguage] ?? localLanguage
            );
        }
      }
      for (const language of expectedLanguages) {
        if (pulled?.translations[language]?.local?.value == null) {
          result.remainingMissingTranslations.push({
            key,
            namespace,
            language
          });
        }
      }
    }
  }
  return result;
}

async function confirmLocalOnlyRemoval(removedKeys, prompt) {
  const preview = removedKeys.slice(0, 5);
  const remaining = removedKeys.length - preview.length;
  const keyList = preview.map((key) => formatNamespacedKey(key)).join(", ") + (remaining > 0 ? `, ... +${remaining} more` : "");
  console.info(
    `
  ${FgYellow}${removedKeys.length} local key${removedKeys.length !== 1 ? "s" : ""} not on the server will be removed from local files:${Reset}`
  );
  console.info(`  ${Dim}${keyList}${Reset}
`);
  return prompt.confirm({
    message: "Remove them from local files? (No keeps them in place)"
  });
}

async function pullTransformFiles({
  transformConfigs,
  transforms,
  mergedKeysByKeyByNamespace,
  allLanguages,
  selectedKeys,
  fileAPI,
  cwd
}) {
  const filesToPull = {};
  const previousContents = {};
  for (const config of transformConfigs) {
    const namespace = exists(config.namespace, "Transform must have namespace");
    const transform = exists(
      transforms.get(config.path),
      `Transform not loaded for "${config.path}"`
    );
    const mergedKeysByKey = mergedKeysByKeyByNamespace[namespace] ?? {};
    const localToRemote = config.mapLocalToRemote ?? {};
    const remoteToLocal = invertMap(config.mapLocalToRemote);
    const languagePairs = config.languages ? config.languages.map((local) => ({
      local,
      remote: localToRemote[local] ?? local
    })) : allLanguages.map((l) => ({
      local: remoteToLocal[l.code] ?? l.code,
      remote: l.code
    }));
    const translations = {};
    for (const { local, remote } of languagePairs) {
      translations[local] = {};
      for (const [key, universalKey] of Object.entries(mergedKeysByKey)) {
        const translation = universalKey.translations[remote];
        const isSelectedForPull = !selectedKeys || selectedKeys.has(getComparisonKey({ key, namespace }));
        const hasServerKey = universalKey.server != null;
        const serverValue = translation?.server?.currentValue;
        const value = isSelectedForPull && (!selectedKeys || hasServerKey) ? serverValue ?? translation?.local?.value : translation?.local?.value;
        if (value != null) {
          translations[local][key] = value;
        }
      }
    }
    const pathPattern = config.path.replace(/^\.\//, "");
    const fullPath = cwd ? join(cwd, pathPattern) : pathPattern;
    let currentContent = null;
    try {
      currentContent = await fileAPI.readFile(fullPath);
    } catch {
    }
    previousContents[pathPattern] = currentContent;
    try {
      filesToPull[pathPattern] = transform.pull(translations, currentContent);
    } catch (err) {
      throw new Error(
        `Transform pull failed for "${config.path}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return { files: filesToPull, previousContents };
}

const balanced = (a, b, str) => {
    const ma = a instanceof RegExp ? maybeMatch(a, str) : a;
    const mb = b instanceof RegExp ? maybeMatch(b, str) : b;
    const r = ma !== null && mb != null && range(ma, mb, str);
    return (r && {
        start: r[0],
        end: r[1],
        pre: str.slice(0, r[0]),
        body: str.slice(r[0] + ma.length, r[1]),
        post: str.slice(r[1] + mb.length),
    });
};
const maybeMatch = (reg, str) => {
    const m = str.match(reg);
    return m ? m[0] : null;
};
const range = (a, b, str) => {
    let begs, beg, left, right = undefined, result;
    let ai = str.indexOf(a);
    let bi = str.indexOf(b, ai + 1);
    let i = ai;
    if (ai >= 0 && bi > 0) {
        if (a === b) {
            return [ai, bi];
        }
        begs = [];
        left = str.length;
        while (i >= 0 && !result) {
            if (i === ai) {
                begs.push(i);
                ai = str.indexOf(a, i + 1);
            }
            else if (begs.length === 1) {
                const r = begs.pop();
                if (r !== undefined)
                    result = [r, bi];
            }
            else {
                beg = begs.pop();
                if (beg !== undefined && beg < left) {
                    left = beg;
                    right = bi;
                }
                bi = str.indexOf(b, i + 1);
            }
            i = ai < bi && ai >= 0 ? ai : bi;
        }
        if (begs.length && right !== undefined) {
            result = [left, right];
        }
    }
    return result;
};

const escSlash = '\0SLASH' + Math.random() + '\0';
const escOpen = '\0OPEN' + Math.random() + '\0';
const escClose = '\0CLOSE' + Math.random() + '\0';
const escComma = '\0COMMA' + Math.random() + '\0';
const escPeriod = '\0PERIOD' + Math.random() + '\0';
const escSlashPattern = new RegExp(escSlash, 'g');
const escOpenPattern = new RegExp(escOpen, 'g');
const escClosePattern = new RegExp(escClose, 'g');
const escCommaPattern = new RegExp(escComma, 'g');
const escPeriodPattern = new RegExp(escPeriod, 'g');
const slashPattern = /\\\\/g;
const openPattern = /\\{/g;
const closePattern = /\\}/g;
const commaPattern = /\\,/g;
const periodPattern = /\\\./g;
const EXPANSION_MAX = 100_000;
// `EXPANSION_MAX` caps the *number* of expansions, but not their length. An
// input like `'{a,b}'.repeat(1500)` stays under that count - its output is
// truncated to 100k results - while making every result ~1500 characters
// long. The result set, and the intermediate arrays built while combining
// brace sets, then grow large enough to exhaust memory and crash the process
// (CVE-2026-14257). `EXPANSION_MAX_LENGTH` bounds the total number of
// characters the accumulator may hold at any point, so memory stays flat no
// matter how many brace groups are chained. The limit sits well above any
// realistic expansion (100k results hitting `EXPANSION_MAX` measure ~1M
// characters) so legitimate input is unaffected.
const EXPANSION_MAX_LENGTH = 4_000_000;
// `expand_` recurses once per level of brace *nesting* - both when expanding a
// set's comma members and when re-wrapping a set whose body is a single part.
// The CVE-2026-14257 fix made the *tail* iterative (recursion on `m.post`, one
// level per chained group), which left nesting depth unbounded: about 3,100
// levels of `{{{...a,b...}}}` - only ~6KB of input - exhausted the native stack
// and crashed the process. `EXPANSION_MAX_DEPTH` bounds how deep the parser
// will follow nesting. It sits far above any realistic pattern and well below
// the depth at which the stack runs out.
const EXPANSION_MAX_DEPTH = 1_000;
// Bash keeps a quirk where a brace group followed by a comma set still expands
// (`{a},b}`). The parser implements it by rewriting the string and restarting
// the scan, absorbing one `}` per pass. `n` trailing braces therefore cost `n`
// full passes over a string that itself grows by one `escClose` sentinel each
// time - quadratic in `n`, with a ~26x constant from the sentinel's length.
// 128KB of `'{a}' + '}'.repeat(n) + ',z}'` blocked the event loop for 27
// seconds to produce two results. `EXPANSION_MAX_REWRITES` bounds how many
// times the scan may restart. Real `{a},b}` input needs a handful.
const EXPANSION_MAX_REWRITES = 1_000;
function numeric(str) {
    return !isNaN(str) ? parseInt(str, 10) : str.charCodeAt(0);
}
function escapeBraces(str) {
    return str
        .replace(slashPattern, escSlash)
        .replace(openPattern, escOpen)
        .replace(closePattern, escClose)
        .replace(commaPattern, escComma)
        .replace(periodPattern, escPeriod);
}
function unescapeBraces(str) {
    return str
        .replace(escSlashPattern, '\\')
        .replace(escOpenPattern, '{')
        .replace(escClosePattern, '}')
        .replace(escCommaPattern, ',')
        .replace(escPeriodPattern, '.');
}
// Like `target.push(...items)` but doesn't overflow the stack
function pushAll(target, items) {
    for (let i = 0; i < items.length; i++) {
        target.push(items[i]);
    }
}
/**
 * Basically just str.split(","), but handling cases
 * where we have nested braced sections, which should be
 * treated as individual members, like {a,{b,c},d}
 */
function parseCommaParts(str) {
    const parts = [];
    // Walk the brace groups iteratively. Recursing on `post` once per group let a
    // chain of them exhaust the stack - the parsing-side counterpart to
    // the `expand_` overflow fixed for CVE-2026-14257, and not something `max` or
    // `maxLength` can bound, since it happens before expansion.
    //
    // The part the next chunk continues
    let carry = '';
    for (;;) {
        const m = balanced('{', '}', str);
        if (!m) {
            const tail = str.split(',');
            tail[0] = carry + tail[0];
            pushAll(parts, tail);
            return parts;
        }
        const { pre, body, post } = m;
        const p = pre.split(',');
        p[0] = carry + p[0];
        p[p.length - 1] += '{' + body + '}';
        if (!post.length) {
            pushAll(parts, p);
            return parts;
        }
        carry = p.pop();
        pushAll(parts, p);
        str = post;
    }
}
function expand(str, options = {}) {
    if (!str) {
        return [];
    }
    const { max = EXPANSION_MAX, maxLength = EXPANSION_MAX_LENGTH, maxDepth = EXPANSION_MAX_DEPTH, maxRewrites = EXPANSION_MAX_REWRITES, } = options;
    // I don't know why Bash 4.3 does this, but it does.
    // Anything starting with {} will have the first two bytes preserved
    // but *only* at the top level, so {},a}b will not expand to anything,
    // but a{},b}c will be expanded to [a}c,abc].
    // One could argue that this is a bug in Bash, but since the goal of
    // this module is to match Bash's rules, we escape a leading {}
    if (str.slice(0, 2) === '{}') {
        str = '\\{\\}' + str.slice(2);
    }
    return expand_(escapeBraces(str), max, maxLength, maxDepth, 0, maxRewrites, true).map(unescapeBraces);
}
function embrace(str) {
    return '{' + str + '}';
}
function isPadded(el) {
    return /^-?0\d/.test(el);
}
function lte(i, y) {
    return i <= y;
}
function gte(i, y) {
    return i >= y;
}
// Build `{ acc[a] + pre + values[v] }` for every combination, capping the
// number of results at `max` and the total number of characters at `maxLength`.
// This is the one place output grows, so bounding it here keeps the single
// accumulator - and therefore memory - flat regardless of how many brace groups
// are combined (CVE-2026-14257).
function combine(acc, pre, values, max, maxLength, dropEmpties) {
    const out = [];
    let length = 0;
    for (let a = 0; a < acc.length; a++) {
        for (let v = 0; v < values.length; v++) {
            if (out.length >= max)
                return out;
            const expansion = acc[a] + pre + values[v];
            // Bash drops empty results at the top level. Skip them before they count
            // against `max`, so `max` bounds the number of *kept* results.
            if (dropEmpties && !expansion)
                continue;
            if (length + expansion.length > maxLength)
                return out;
            out.push(expansion);
            length += expansion.length;
        }
    }
    return out;
}
// The expansion values of a single numeric (`1..5`) or alphabetic (`a..e..2`)
// sequence body.
function expandSequence(body, isAlphaSequence, max, maxLength) {
    const n = body.split(/\.\./);
    const N = [];
    // A sequence body always splits into two or three parts, but the compiler
    // can't know that.
    /* c8 ignore start */
    if (n[0] === undefined || n[1] === undefined) {
        return N;
    }
    /* c8 ignore stop */
    const x = numeric(n[0]);
    const y = numeric(n[1]);
    const width = Math.max(n[0].length, n[1].length);
    let incr = n.length === 3 && n[2] !== undefined ?
        Math.max(Math.abs(numeric(n[2])), 1)
        : 1;
    let test = lte;
    const reverse = y < x;
    if (reverse) {
        incr *= -1;
        test = gte;
    }
    const pad = n.some(isPadded);
    let length = 0;
    for (let i = x; test(i, y) && N.length < max; i += incr) {
        let c;
        if (isAlphaSequence) {
            c = String.fromCharCode(i);
            if (c === '\\') {
                c = '';
            }
        }
        else {
            c = String(i);
            if (pad) {
                const need = width - c.length;
                if (need > 0) {
                    const z = new Array(need + 1).join('0');
                    if (i < 0) {
                        c = '-' + z + c.slice(1);
                    }
                    else {
                        c = z + c;
                    }
                }
            }
        }
        if (length + c.length > maxLength)
            break;
        N.push(c);
        length += c.length;
    }
    return N;
}
function expand_(str, max, maxLength, maxDepth, depth, maxRewrites, isTop) {
    // Too deeply nested to keep following: treat the rest as literal, the same
    // way a group that cannot expand is already handled. Truncating rather than
    // throwing keeps `expand` total, matching `max` and `maxLength`.
    if (depth > maxDepth) {
        return [str];
    }
    // Consume the string's top-level brace groups left to right, threading a
    // running set of combined prefixes (`acc`). Expanding the tail iteratively -
    // rather than recursing on `m.post` once per group - keeps the native stack
    // depth constant, so deeply chained input (`'{a,b}'.repeat(3000)`) can no
    // longer overflow the stack, and leaves a single accumulator whose size
    // `maxLength` bounds directly (CVE-2026-14257).
    let acc = [''];
    // Bash drops empty results, but only when the *first* top-level group is a
    // comma set - a sequence like `{a..\}` may legitimately yield ''. The drop
    // is on the final strings, so it is applied to whichever `combine` produces
    // them (the one with no brace set left in the tail).
    // How many times the `{a},b}` rewrite below has restarted the scan. Each pass
    // re-reads the whole string, so leaving this unbounded is quadratic.
    let rewrites = 0;
    let dropEmpties = false;
    let firstGroup = true;
    for (;;) {
        const m = balanced('{', '}', str);
        // No brace set left: the rest of the string is literal.
        if (!m) {
            return combine(acc, str, [''], max, maxLength, dropEmpties);
        }
        // no need to expand pre, since it is guaranteed to be free of brace-sets
        const pre = m.pre;
        if (/\$$/.test(pre)) {
            acc = combine(acc, pre + '{' + m.body + '}', [''], max, maxLength, dropEmpties && !m.post.length);
            firstGroup = false;
            if (!m.post.length)
                break;
            str = m.post;
            continue;
        }
        const isNumericSequence = /^-?\d+\.\.-?\d+(?:\.\.-?\d+)?$/.test(m.body);
        const isAlphaSequence = /^[a-zA-Z]\.\.[a-zA-Z](?:\.\.-?\d+)?$/.test(m.body);
        const isSequence = isNumericSequence || isAlphaSequence;
        const isOptions = m.body.indexOf(',') >= 0;
        if (!isSequence && !isOptions) {
            // {a},b}
            if (rewrites < maxRewrites && m.post.match(/,(?!,).*\}/)) {
                rewrites++;
                str = m.pre + '{' + m.body + escClose + m.post;
                isTop = true;
                continue;
            }
            // Nothing here expands, so the whole remaining string is literal.
            return combine(acc, pre + '{' + m.body + '}' + m.post, [''], max, maxLength, dropEmpties);
        }
        if (firstGroup) {
            dropEmpties = isTop && !isSequence;
            firstGroup = false;
        }
        let values;
        if (isSequence) {
            values = expandSequence(m.body, isAlphaSequence, max, maxLength);
        }
        else {
            let n = parseCommaParts(m.body);
            if (n.length === 1 && n[0] !== undefined) {
                // x{{a,b}}y ==> x{a}y x{b}y
                n = expand_(n[0], max, maxLength, maxDepth, depth + 1, maxRewrites, false).map(embrace);
                //XXX is this necessary? Can't seem to hit it in tests.
                /* c8 ignore start */
                if (n.length === 1) {
                    acc = combine(acc, pre + n[0], [''], max, maxLength, dropEmpties && !m.post.length);
                    if (!m.post.length)
                        break;
                    str = m.post;
                    continue;
                }
                /* c8 ignore stop */
            }
            // Values that `combine` is going to drop as empty produce no result, so
            // they must not count against `max` - otherwise `{a,,b}` with `max: 2`
            // would stop at `['a', '']` and yield one result instead of two. Skipping
            // them outright keeps `values` bounded while leaving `max` a bound on
            // *kept* results.
            let dropsEmpties = dropEmpties && !m.post.length && !pre;
            for (let d = 0; dropsEmpties && d < acc.length; d++) {
                if (acc[d]) {
                    dropsEmpties = false;
                }
            }
            values = [];
            let valuesLength = 0;
            outer: for (let j = 0; j < n.length; j++) {
                const expanded = expand_(n[j], max, maxLength, maxDepth, depth + 1, maxRewrites, false);
                for (let k = 0; k < expanded.length; k++) {
                    const v = expanded[k];
                    if (dropsEmpties && !v)
                        continue;
                    if (values.length >= max ||
                        valuesLength + v.length > maxLength) {
                        break outer;
                    }
                    values.push(v);
                    valuesLength += v.length;
                }
            }
        }
        acc = combine(acc, pre, values, max, maxLength, dropEmpties && !m.post.length);
        if (!m.post.length)
            break;
        str = m.post;
    }
    return acc;
}

// One digit, or a class of digits from a to b.
const digit = (a, b) => a === b ?
    { t: 'lit', ch: String(a) }
    : { t: 'class', re: new RegExp(`^[${a}-${b}]$`) };
const prefix = (d, alts) => alts.map(s => [digit(d, d), ...s]);
// The digit strings from a to b, which have the same length.
const fixed = (a, b) => {
    if (!a)
        return [[]];
    let lo = +a[0];
    let hi = +b[0];
    const ra = a.slice(1);
    const rb = b.slice(1);
    if (lo === hi)
        return prefix(lo, fixed(ra, rb));
    const zeros = '0'.repeat(ra.length);
    const nines = '9'.repeat(ra.length);
    const out = [];
    if (ra !== zeros)
        out.push(...prefix(lo++, fixed(ra, nines)));
    const last = rb === nines ? [] : prefix(hi--, fixed(zeros, rb));
    if (lo <= hi) {
        out.push([digit(lo, hi), ...Array.from(ra, () => digit(0, 9))]);
    }
    out.push(...last);
    return out;
};
// The numbers from a to b, where 0 <= a <= b. If width is set, each
// one has leading zeros to make it that many digits.
const nonneg = (a, b, width) => {
    if (width) {
        return fixed(String(a).padStart(width, '0'), String(b).padStart(width, '0'));
    }
    const out = [];
    for (let len = String(a).length; len <= String(b).length; len++) {
        const lo = Math.max(a, len === 1 ? 0 : 10 ** (len - 1));
        const hi = Math.min(b, 10 ** len - 1);
        out.push(...fixed(String(lo), String(hi)));
    }
    return out;
};
/**
 * The strings that the bash brace expansion `{lo..hi}` makes, as
 * the alternatives of an `@(...)` extglob. Each one is a sequence of
 * digits and digit classes, so there are only a few of them, even for
 * a large range.
 *
 * If either end has a leading zero, such as `{01..10}`, each number
 * has leading zeros to make it as long as the longer end, counting a
 * `-` sign. So `{-05..3}` makes `-05` to `-01`, then `000` to `003`.
 *
 * Returns undefined if either end is not a safe integer.
 */
const numericRange = (loStr, hiStr) => {
    let lo = Number(loStr);
    let hi = Number(hiStr);
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi))
        return;
    if (lo > hi)
        [lo, hi] = [hi, lo];
    const padded = /^-?0\d/.test(loStr) || /^-?0\d/.test(hiStr);
    const width = padded ? Math.max(loStr.length, hiStr.length) : 0;
    const out = [];
    if (lo < 0) {
        const neg = nonneg(Math.max(-hi, 1), -lo, width && width - 1);
        out.push(...neg.map(s => [{ t: 'lit', ch: '-' }, ...s]));
    }
    if (hi >= 0)
        out.push(...nonneg(Math.max(lo, 0), hi, width));
    return out;
};

// translate the various posix character classes into unicode properties
// this works across all unicode locales
// { <posix class>: [<translation>, negated]
const posixClasses = {
    '[:alnum:]': ['\\p{L}\\p{Nl}\\p{Nd}'],
    '[:alpha:]': ['\\p{L}\\p{Nl}'],
    '[:ascii:]': ['\\x' + '00-\\x' + '7f'],
    '[:blank:]': ['\\p{Zs}\\t'],
    '[:cntrl:]': ['\\p{Cc}'],
    '[:digit:]': ['\\p{Nd}'],
    '[:graph:]': ['\\p{Z}\\p{C}', true],
    '[:lower:]': ['\\p{Ll}'],
    '[:print:]': ['\\p{C}', true],
    '[:punct:]': ['\\p{P}\\p{S}'],
    '[:space:]': ['\\p{Z}\\t\\r\\n\\v\\f'],
    '[:upper:]': ['\\p{Lu}'],
    '[:word:]': ['\\p{L}\\p{Nl}\\p{Nd}\\p{Pc}'],
    '[:xdigit:]': ['A-Fa-f0-9'],
};
// only need to escape a few things inside of brace expressions
// escapes: [ \ ] -
const braceEscape = (s) => s.replace(/[[\]\\-]/g, '\\$&');
const noMatch = /$./;
// Takes a glob string at a posix brace expression. Returns a RegExp
// that tests one character, and the number of glob chars consumed.
// If the class is not closed, consumed is 0, and the `[` must be
// treated as a literal character.
// Out of order ranges are removed. If nothing is left, the RegExp
// is `/$./`, and the rest of the glob is consumed, so that the
// whole glob cannot match.
const parseClass = (glob, position, nocase = false, form) => {
    // normalize one class member, if it stays one code point
    const norm = (c) => {
        const n = form ? c.normalize(form) : c;
        return [...n].length === 1 ? n : c;
    };
    const pos = position;
    /* c8 ignore start */
    if (glob.charAt(pos) !== '[') {
        throw new Error('not in a brace expression');
    }
    /* c8 ignore stop */
    const ranges = [];
    const negs = [];
    let i = pos + 1;
    let sawStart = false;
    let escaping = false;
    let negate = false;
    let endPos = pos;
    let rangeStart = '';
    WHILE: while (i < glob.length) {
        const c = String.fromCodePoint(glob.codePointAt(i));
        if ((c === '!' || c === '^') && i === pos + 1) {
            negate = true;
            i++;
            continue;
        }
        if (c === ']' && sawStart && !escaping) {
            endPos = i + 1;
            break;
        }
        sawStart = true;
        if (c === '\\') {
            if (!escaping) {
                escaping = true;
                i++;
                continue;
            }
            // escaped \ char, fall through and treat like normal char
        }
        if (c === '[' && !escaping) {
            // either a posix class, a collation equivalent, or just a [
            for (const [cls, [unip, neg]] of Object.entries(posixClasses)) {
                if (glob.startsWith(cls, i)) {
                    // invalid, [a-[] is fine, but not [a-[:alpha]]
                    if (rangeStart) {
                        return [noMatch, glob.length - pos];
                    }
                    i += cls.length;
                    if (neg)
                        negs.push(unip);
                    else
                        ranges.push(unip);
                    continue WHILE;
                }
            }
        }
        // now it's just a normal character, effectively
        escaping = false;
        const n = norm(c);
        if (rangeStart) {
            // throw this range away if it's not valid, but others
            // can still match.
            if (n.codePointAt(0) > rangeStart.codePointAt(0)) {
                ranges.push(braceEscape(rangeStart) + '-' + braceEscape(n));
            }
            else if (n === rangeStart) {
                ranges.push(braceEscape(n));
            }
            rangeStart = '';
            i += c.length;
            continue;
        }
        // now might be the start of a range.
        // can be either c-d or c-] or c<more...>] or c] at this point
        if (glob.startsWith('-]', i + c.length)) {
            ranges.push(braceEscape(n + '-'));
            i += c.length + 1;
            continue;
        }
        if (glob.startsWith('-', i + c.length)) {
            rangeStart = n;
            i += c.length + 1;
            continue;
        }
        // not the start of a range, just a single character
        ranges.push(braceEscape(n));
        i += c.length;
    }
    if (endPos < i) {
        // didn't see the end of the class, not a valid class,
        // but might still be valid as a literal match.
        return [noMatch, 0];
    }
    // if we got no ranges and no negates, then we have a range that
    // cannot possibly match anything, and that poisons the whole glob
    if (!ranges.length && !negs.length) {
        return [noMatch, glob.length - pos];
    }
    const sranges = '[' + (negate ? '^' : '') + ranges.join('') + ']';
    const snegs = '[' + (negate ? '' : '^') + negs.join('') + ']';
    const comb = '^' +
        (ranges.length && negs.length ? '(' + sranges + '|' + snegs + ')'
            : ranges.length ? sranges
                : snegs);
    return [new RegExp(comb, nocase ? 'iu' : 'u'), endPos - pos];
};

// the end of the pattern, or of a negated sub-pattern
const MATCH = { t: 'match', id: 0 };
const extTypes = '!?+*@';
const lit = (ch) => ({ t: 'lit', ch });
const reEscape = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
// a RegExp that only matches `s`, with unicode case folding
const newFoldRe = (s) => new RegExp(`^${reEscape(s)}$`, 'iu');
// foldRe for one literal char. The same chars are in most patterns,
// so keep them. A RegExp without the `g` or `y` flag has no state to
// share.
const foldCache = new Map();
const foldRe = (ch) => {
    let re = foldCache.get(ch);
    if (!re) {
        re = newFoldRe(ch);
        if (foldCache.size >= 1000)
            foldCache.clear();
        foldCache.set(ch, re);
    }
    return re;
};
const litMatch = (l, c) => {
    if (c === l.ch)
        return true;
    if (!l.re)
        return false;
    const code = c.charCodeAt(0);
    if (code >= 128)
        return l.re.test(c);
    const ascii = (l.ascii ??= new Uint8Array(128));
    ascii[code] ||= l.re.test(c) ? 1 : 2;
    return ascii[code] === 1;
};
const tokenize = (p, nocase, noext, form, mark) => {
    const toks = [];
    for (let i = 0; i < p.length;) {
        const c = String.fromCodePoint(p.codePointAt(i));
        if (mark) {
            // a \ before a range would only escape its first char
            const m = c === '\\' && p.startsWith(mark, i + 1) ? 1 : 0;
            if (m || c === mark) {
                const start = i + m + mark.length;
                const end = p.indexOf(mark, start);
                const r = /^(-?\d+)\.\.(-?\d+)$/.exec(p.slice(start, end));
                const alts = end !== -1 && r && numericRange(r[1], r[2]);
                if (alts) {
                    toks.push({ t: 'ext', type: '@', alts });
                    i = end + mark.length;
                    continue;
                }
            }
        }
        if (c === '\\') {
            // a trailing \ is a literal \
            const e = p.codePointAt(i + 1);
            const ch = e === undefined ? c : String.fromCodePoint(e);
            toks.push(lit(ch));
            i += 1 + ch.length;
            continue;
        }
        if (c === '[') {
            const [re, consumed] = parseClass(p, i, nocase, form);
            if (consumed) {
                toks.push({ t: 'class', re });
                i += consumed;
                continue;
            }
        }
        if (!noext && extTypes.includes(c) && p[i + 1] === '(') {
            toks.push({ t: 'open', type: c });
            i += 2;
            continue;
        }
        toks.push(!noext && c === '|' ? { t: 'bar' }
            : !noext && c === ')' ? { t: 'close' }
                : c === '*' ? { t: 'star' }
                    : c === '?' ? { t: 'any' }
                        : lit(c));
        i += c.length;
    }
    return toks;
};
// map each open token index to the index of its close token
const pair = (toks) => {
    const pairs = new Map();
    const stack = [];
    toks.forEach((tok, i) => {
        if (tok.t === 'open')
            stack.push(i);
        else if (tok.t === 'close' && stack.length)
            pairs.set(stack.pop(), i);
    });
    return pairs;
};
// build the alternatives between start and end. An open token that
// is not closed is never inside a closed extglob, so bar and close
// tokens are only literal at the top level.
const build = (toks, pairs, start, end, top) => {
    let seq = [];
    const alts = [seq];
    for (let i = start; i < end; i++) {
        const tok = toks[i];
        const close = pairs.get(i);
        if (tok.t === 'open' && close !== undefined) {
            const sub = build(toks, pairs, i + 1, close, false);
            seq.push({ t: 'ext', type: tok.type, alts: sub });
            i = close;
        }
        else if (tok.t === 'bar' && !top) {
            alts.push((seq = []));
        }
        else if (tok.t === 'open') {
            seq.push(lit(tok.type), lit('('));
        }
        else if (tok.t === 'bar') {
            seq.push(lit('|'));
        }
        else if (tok.t === 'close') {
            seq.push(lit(')'));
        }
        else {
            seq.push(tok);
        }
    }
    return alts;
};
// normalize each run of literal chars as one string, so that a char
// and the combining marks after it compose (or decompose) together.
// Syntax is already parsed, so a char that normalizes to a syntax
// char (such as full-width `＊` in NFKC) stays a literal.
const normalize = (items, form) => {
    const out = [];
    let run = '';
    const flush = () => {
        for (const ch of run.normalize(form))
            out.push(lit(ch));
        run = '';
    };
    for (const it of items) {
        if (it.t === 'lit') {
            run += it.ch;
            continue;
        }
        flush();
        out.push(it.t === 'ext' ?
            { ...it, alts: it.alts.map(a => normalize(a, form)) }
            : it);
    }
    flush();
    return out;
};
// the start node, and the number of node ids. Ids are dense, from 0
// for the match node.
const compile = (items, nocase) => {
    let id = 1;
    const split = (out) => ({ t: 'split', id: id++, out });
    const seq = (items, next) => items.reduceRight((next, it) => item(it, next), next);
    const item = (it, next) => {
        switch (it.t) {
            case 'lit':
                const re = nocase ? foldRe(it.ch) : undefined;
                return { t: 'lit', id: id++, ch: it.ch, re, next };
            case 'any':
            case 'star':
                return { t: it.t, id: id++, next };
            case 'class':
                return { t: 'class', id: id++, re: it.re, next };
        }
        const alts = (next) => it.alts.map(a => seq(a, next));
        switch (it.type) {
            case '@':
                return split(alts(next));
            case '?':
                return split([next, ...alts(next)]);
            case '!':
                return { t: 'neg', id: id++, sub: split(alts(MATCH)), next };
        }
        // * and +, loop back after each match
        const after = split([]);
        const entry = split(alts(after));
        after.out.push(next, entry);
        return it.type === '*' ? after : entry;
    };
    const start = seq(items, MATCH);
    return [start, id];
};
// one line per node, in the order that a walk from the start
// reaches them. Edges point to node ids. The nodes of a negated
// sub-pattern are indented under their negation.
const show = (start) => {
    const lines = [];
    const seen = new Set();
    const ref = (n) => (n.t === 'match' ? 'match' : String(n.id));
    const walk = (n, indent) => {
        if (n.t === 'match' || seen.has(n))
            return;
        seen.add(n);
        const line = (desc) => lines.push(`${indent}${n.id}: ${desc}`);
        switch (n.t) {
            case 'split':
                line(`split -> ${n.out.map(ref).join(', ')}`);
                for (const o of n.out)
                    walk(o, indent);
                return;
            case 'neg':
                line(`!(${ref(n.sub)}) -> ${ref(n.next)}`);
                walk(n.sub, indent + '  ');
                return walk(n.next, indent);
            case 'lit':
                line(`${JSON.stringify(n.ch)} -> ${ref(n.next)}`);
                break;
            case 'class':
                line(`${n.re} -> ${ref(n.next)}`);
                break;
            default:
                line(`${n.t === 'any' ? '?' : '*'} -> ${ref(n.next)}`);
        }
        walk(n.next, indent);
    };
    walk(start, '');
    return [`start -> ${ref(start)}`, ...lines].join('\n');
};
// The threads at one position in the string. Each node thread is
// only kept once, and runs with the same state are only kept once,
// so that identical threads merge. The match node is not in
// `threads`, because it can not step. It sets `match` instead.
class State {
    // set by the Sim, to mark the nodes that this state has
    gen;
    threads = [];
    match = false;
    runs = [];
    // the sorted ids of the threads, with 0 for a match, once the
    // state is done
    ids = [];
    constructor(gen) {
        this.gen = gen;
    }
    // no threads, so nothing more can match
    get dead() {
        return !this.threads.length && !this.match && !this.runs.length;
    }
}
// true if the two states hold the same threads
const sameState = (a, b) => {
    if (a.ids.length !== b.ids.length)
        return false;
    if (a.runs.length !== b.runs.length)
        return false;
    if (a.ids.some((id, i) => id !== b.ids[i]))
        return false;
    return a.runs.every(r => b.runs.some(o => o.neg === r.neg && sameState(o.state, r.state)));
};
const marks = (size) => ({
    has: new Float64Array(size),
    seen: new Float64Array(size),
    gen: 0,
});
class Sim {
    // `.` and `..` only match literal dots, even with `dot:true`
    dots;
    // the string starts with `.`, and `dot:true` is not set
    dotStart;
    #marks;
    constructor(dots, dotStart, marks) {
        this.dots = dots;
        this.dotStart = dotStart;
        this.#marks = marks;
    }
    state() {
        return new State(++this.#marks.gen);
    }
    // sort the ids of a state, once it has all of its threads
    done(state) {
        state.ids = state.threads.map(n => n.id).sort((a, b) => a - b);
        if (state.match)
            state.ids.unshift(MATCH.id);
        return state;
    }
    // true the first time that the state walks through the node, so
    // that loops in the graph stop
    #visit(state, node) {
        const { seen } = this.#marks;
        if (seen[node.id] === state.gen)
            return false;
        seen[node.id] = state.gen;
        return true;
    }
    #addThread(state, node) {
        const { has } = this.#marks;
        if (has[node.id] === state.gen)
            return false;
        has[node.id] = state.gen;
        state.threads.push(node);
        return true;
    }
    // wildcards only match a leading dot if `dot:true`. In a negated
    // sub-pattern, this does not apply, because the negation itself
    // can not match a leading dot.
    restricted(i, top) {
        return top && (this.dots || (this.dotStart && i === 0));
    }
    add(state, node, i, top) {
        switch (node.t) {
            case 'split':
                if (!this.#visit(state, node))
                    return;
                for (const o of node.out)
                    this.add(state, o, i, top);
                return;
            case 'neg':
                if (!this.#visit(state, node))
                    return;
                const sub = this.state();
                this.add(sub, node.sub, i, false);
                this.done(sub);
                return this.addRun(state, { t: 'run', neg: node, state: sub }, i, top);
            case 'star':
                // a * can not start a dotfile, even if it matches nothing
                if (this.restricted(i, top))
                    return;
                if (this.#addThread(state, node))
                    this.add(state, node.next, i, top);
                return;
            case 'match':
                state.match = true;
                return;
            default:
                this.#addThread(state, node);
        }
    }
    addRun(state, run, i, top) {
        for (const r of state.runs) {
            if (r.neg === run.neg && sameState(r.state, run.state))
                return;
        }
        state.runs.push(run);
        if (!run.state.match) {
            this.add(state, run.neg.next, i, top);
        }
    }
    // the threads after char `c`, at index `i`
    step(state, c, i, top) {
        const next = this.state();
        for (const th of state.threads) {
            switch (th.t) {
                case 'lit':
                    if (litMatch(th, c)) {
                        this.add(next, th.next, i + 1, top);
                    }
                    break;
                case 'any':
                    if (!this.restricted(i, top))
                        this.add(next, th.next, i + 1, top);
                    break;
                case 'class':
                    if (!this.restricted(i, top) && th.re.test(c)) {
                        this.add(next, th.next, i + 1, top);
                    }
                    break;
                case 'star':
                    if (!this.restricted(i, top))
                        this.add(next, th, i + 1, top);
            }
        }
        if (!this.restricted(i, top)) {
            for (const run of state.runs) {
                // a sub-pattern with no threads can not match again, so the
                // run stays the same
                if (run.state.dead) {
                    this.addRun(next, run, i + 1, top);
                    continue;
                }
                const sub = this.step(run.state, c, i, false);
                this.addRun(next, { t: 'run', neg: run.neg, state: sub }, i + 1, top);
            }
        }
        return this.done(next);
    }
}
// A canonical key for the threads in a state. States with the same
// key hold the same threads, so they match the same strings.
const stateKey = (state) => {
    const ids = state.ids.join();
    if (!state.runs.length)
        return ids;
    const runs = state.runs.map(r => `${r.neg.id}(${stateKey(r.state)})`);
    return `${ids}|${runs.sort().join('|')}`;
};
// The cache can hold about this many chars of state keys and
// transitions. When it is full, it is cleared, so that a pattern
// can not use an unbounded amount of memory.
const DFA_BUDGET = 1 << 18;
// A cache of the states that the simulation reaches, built as the
// matcher is used. Each char of a string is then one Map lookup,
// once the states that it leads to are known.
//
// The dot rules only restrict the first char of a dotfile (strings
// that are only `.` or `..` do not use the cache). So a dotfile
// starts at its own state, which takes its first step with the
// restriction, and every other state takes steps without it.
class Dfa {
    #start;
    #states = new Map();
    #size = 0;
    #plain;
    #dotStart;
    #sim;
    #dotSim;
    constructor(start, marks) {
        this.#start = start;
        this.#sim = new Sim(false, false, marks);
        this.#dotSim = new Sim(false, true, marks);
    }
    #make(state) {
        return {
            state,
            match: state.match,
            dead: state.dead,
            next: new Map(),
        };
    }
    #intern(state) {
        const key = stateKey(state);
        const found = this.#states.get(key);
        if (found)
            return found;
        if (this.#size > DFA_BUDGET)
            this.#clear();
        const d = this.#make(state);
        this.#states.set(key, d);
        this.#size += key.length + 1;
        return d;
    }
    #clear() {
        this.#states.clear();
        this.#size = 0;
        this.#plain = undefined;
        this.#dotStart = undefined;
    }
    start(dotStart) {
        if (dotStart) {
            if (this.#dotStart)
                return this.#dotStart;
            const state = this.#dotSim.state();
            this.#dotSim.add(state, this.#start, 0, true);
            return (this.#dotStart = this.#make(this.#dotSim.done(state)));
        }
        if (this.#plain)
            return this.#plain;
        const state = this.#sim.state();
        this.#sim.add(state, this.#start, 0, true);
        return (this.#plain = this.#intern(this.#sim.done(state)));
    }
    // the next state, after a miss in `d.ascii`
    next(d, c) {
        const code = c.charCodeAt(0);
        const found = code < 128 ? undefined : d.next.get(c);
        if (found)
            return found;
        // the dotfile start is not in the cache, so it is never shared
        const n = d === this.#dotStart ?
            this.#intern(this.#dotSim.step(d.state, c, 0, true))
            : this.#intern(this.#sim.step(d.state, c, 1, true));
        if (code < 128) {
            if (!d.ascii) {
                d.ascii = new Array(128);
                this.#size += 128;
            }
            d.ascii[code] = n;
        }
        else {
            d.next.set(c, n);
        }
        this.#size++;
        return n;
    }
}
// the nodes in order, if the graph is a single chain
const linear = (start) => {
    const nodes = [];
    for (let n = start; n.t !== 'match'; n = n.next) {
        if (n.t === 'split' || n.t === 'neg')
            return undefined;
        nodes.push(n);
    }
    return nodes;
};
// Match a chain of nodes. Each node other than `*` matches exactly
// one char, so on a failure it is enough to go back to the last `*`
// and let it match one more char. This takes at most
// nodes.length * chars.length steps.
const testLinear = (nodes, chars, start, end) => {
    let ni = 0;
    let ci = start;
    let starNi = -1;
    let starCi = 0;
    while (ci < end) {
        const n = nodes[ni];
        if (n?.t === 'star') {
            starNi = ni++;
            starCi = ci;
            continue;
        }
        const c = chars[ci];
        if (n &&
            (n.t === 'any' ||
                (n.t === 'lit' && litMatch(n, c)) ||
                (n.t === 'class' && n.re.test(c)))) {
            ni++;
            ci++;
            continue;
        }
        if (starNi === -1)
            return false;
        ni = starNi + 1;
        ci = ++starCi;
    }
    while (nodes[ni]?.t === 'star')
        ni++;
    return ni === nodes.length;
};
// The least and most chars that the items can match. These are only
// bounds: a negation can match a string of any length, so it counts
// as 0 to Infinity.
const lengths = (items) => {
    let min = 0;
    let max = 0;
    for (const it of items) {
        const [lo, hi] = itemLengths(it);
        min += lo;
        max += hi;
    }
    return [min, max];
};
const itemLengths = (it) => {
    if (it.t === 'star')
        return [0, Infinity];
    if (it.t !== 'ext')
        return [1, 1];
    if (it.type === '!')
        return [0, Infinity];
    const alts = it.alts.map(lengths);
    const min = Math.min(...alts.map(a => a[0]));
    const max = Math.max(...alts.map(a => a[1]));
    // a loop of alternatives that only match the empty string is empty
    const loop = max === 0 ? 0 : Infinity;
    return (it.type === '@' ? [min, max]
        : it.type === '?' ? [0, max]
            : it.type === '*' ? [0, loop]
                : [min, loop]);
};
// true if the chars from `start` match the literals
const hasAffix = (lits, chars, start) => {
    for (let j = 0; j < lits.length; j++) {
        if (!litMatch(lits[j], chars[start + j]))
            return false;
    }
    return true;
};
// a `/`, or half of a surrogate pair
const slashOrSurrogate = /[/\ud800-\udfff]/;
const surrogate = /[\ud800-\udfff]/;
// a string can be indexed by code point, unless it has surrogate
// pairs
const codePoints = (s) => surrogate.test(s) ? [...s] : s;
const noSlash = (s) => {
    if (s.includes('/')) {
        throw new Error('can only match a single path portion, got: ' + s);
    }
};
class Matcher {
    pattern;
    options;
    #start;
    // the number of node ids
    #size;
    #marks;
    // the Sim for strings that are only `.` or `..`
    #dotsSim;
    // the string to compare, if the pattern has no magic. With
    // `nocase:true`, the RegExp that folds case is made when it is
    // first used.
    #literal;
    #literalFold = false;
    #literalRe;
    // the nodes between the prefix and suffix, if the graph is a
    // single chain
    #linear;
    // the linear nodes are only `*` and `?`, so the length bounds and
    // the prefix and suffix decide the match
    #wild = false;
    // the least and most chars that a match can have
    #min = 0;
    #max = Infinity;
    // the literals that a match must start and end with. Each one
    // matches exactly one char, and they are distinct items in the
    // pattern, so a string that does not have them can not match.
    #prefix = [];
    #suffix = [];
    // the prefix and suffix as strings, if they do not fold case
    #prefixStr;
    #suffixStr;
    // there is a prefix or suffix to check
    #affix = false;
    #dfa;
    #form;
    constructor(pattern, options = {}) {
        if (pattern.includes('/')) {
            throw new Error('can only match a single path portion, got pattern: ' + pattern);
        }
        this.pattern = pattern;
        this.options = options;
        const { nocase = false, noext = false, normalize: n } = options;
        this.#form = n === true ? 'NFC' : n || undefined;
        // a pattern that is only an empty extglob is a literal string,
        // except for `!()`, which matches any non-empty string
        const literal = /^[?*+@]\(\)$/.test(pattern);
        const toks = tokenize(pattern, nocase, noext || literal, this.#form, options.rangeMark);
        let [items] = build(toks, pair(toks), 0, toks.length, true);
        if (this.#form)
            items = normalize(items, this.#form);
        const [start, size] = compile(items, nocase);
        this.#start = start;
        this.#size = size;
        if (items.every(it => it.t === 'lit')) {
            this.#literal = items.map(it => it.ch).join('');
            this.#literalFold = nocase;
        }
        else {
            const lit = (it) => it.t !== 'lit' ? undefined
                : nocase ? { ch: it.ch, re: foldRe(it.ch) }
                    : { ch: it.ch };
            for (const it of items) {
                const l = lit(it);
                if (!l)
                    break;
                this.#prefix.push(l);
            }
            for (let j = items.length - 1; j >= 0; j--) {
                const l = lit(items[j]);
                if (!l)
                    break;
                this.#suffix.unshift(l);
            }
            this.#affix = !!(this.#prefix.length || this.#suffix.length);
            if (!nocase) {
                this.#prefixStr = this.#prefix.map(l => l.ch).join('');
                this.#suffixStr = this.#suffix.map(l => l.ch).join('');
            }
            this.#linear = linear(this.#start)?.slice(this.#prefix.length, -this.#suffix.length || undefined);
            this.#wild = !!this.#linear?.every(n => n.t === 'star' || n.t === 'any');
            const [min, max] = lengths(items);
            this.#min = min;
            this.#max = max;
        }
    }
    test(s) {
        // The `/` check uses the string as given, so with normalization it
        // is a separate step. Otherwise, one scan finds both a `/` and the
        // surrogate pairs that stop the string being indexed by code point.
        if (this.#form) {
            noSlash(s);
            return this.#test(s.normalize(this.#form));
        }
        if (slashOrSurrogate.test(s)) {
            noSlash(s);
            return this.#test(s, [...s]);
        }
        return this.#test(s, s);
    }
    /**
     * The same as {@link Matcher#test}, but the string is not checked
     * for `/` chars, so the result for a string that has one is not
     * defined. Only use it for a string that is known to be one path
     * portion, such as a part of a path that was split on `/`. It can
     * be faster, because some patterns do not need to look at each char
     * of the string.
     */
    testUnchecked(s) {
        return this.#test(this.#form ? s.normalize(this.#form) : s);
    }
    // Test a string that has no `/`. `chars` indexes it by code point.
    // If it is not given, it is only found if a step needs it.
    #test(s, chars) {
        if (this.#literal !== undefined) {
            return this.#literalFold ?
                (this.#literalRe ??= newFoldRe(this.#literal)).test(s)
                : s === this.#literal;
        }
        // the length check means that the prefix and suffix do not
        // overlap. Without the chars, the length in code points is from
        // half of the UTF-16 length (if each one is a surrogate pair) to
        // all of it, which is often enough to know.
        const min = this.#min;
        const max = this.#max;
        if (chars === undefined) {
            const most = s.length;
            const least = (most + 1) >> 1;
            if (most < min || least > max)
                return false;
            if (least < min || most > max)
                chars = codePoints(s);
        }
        if (chars !== undefined &&
            (chars.length < min || chars.length > max)) {
            return false;
        }
        const prefix = this.#prefix.length;
        if (this.#affix) {
            if (this.#prefixStr !== undefined && this.#suffixStr !== undefined) {
                if (!s.startsWith(this.#prefixStr) ||
                    !s.endsWith(this.#suffixStr)) {
                    return false;
                }
            }
            else {
                chars ??= codePoints(s);
                const end = chars.length - this.#suffix.length;
                if (!hasAffix(this.#prefix, chars, 0) ||
                    !hasAffix(this.#suffix, chars, end)) {
                    return false;
                }
            }
        }
        const dotStart = !this.options.dot && s.startsWith('.');
        if (this.#linear) {
            // `.` and `..` only match literal dots, even with `dot:true`
            if (s === '.' || s === '..')
                return false;
            // only a literal can match the leading dot. A `*` can not
            // start a dotfile, even if it matches nothing.
            if (dotStart && !prefix)
                return false;
            if (this.#wild)
                return true;
            chars ??= codePoints(s);
            const end = chars.length - this.#suffix.length;
            return testLinear(this.#linear, chars, prefix, end);
        }
        chars ??= codePoints(s);
        if (s === '.' || s === '..') {
            this.#marks ??= marks(this.#size);
            const sim = (this.#dotsSim ??= new Sim(true, false, this.#marks));
            const start = sim.state();
            sim.add(start, this.#start, 0, true);
            let state = sim.done(start);
            for (let i = 0; i < chars.length; i++) {
                state = sim.step(state, chars[i], i, true);
            }
            return state.match;
        }
        this.#marks ??= marks(this.#size);
        const dfa = (this.#dfa ??= new Dfa(this.#start, this.#marks));
        let d = dfa.start(dotStart);
        // read char codes from the string, so that a one-char string is
        // only made for a cache miss
        const str = chars === s;
        for (let i = 0; i < chars.length; i++) {
            if (d.dead)
                return false;
            const code = str ? s.charCodeAt(i) : chars[i].charCodeAt(0);
            d = d.ascii?.[code] ?? dfa.next(d, chars[i]);
        }
        return d.match;
    }
    /** a readable listing of the state machine */
    toString() {
        return show(this.#start);
    }
}

const MAX_PATTERN_LENGTH = 1024 * 64;
const assertValidPattern = (pattern) => {
    if (typeof pattern !== 'string') {
        throw new TypeError('invalid pattern');
    }
    if (pattern.length > MAX_PATTERN_LENGTH) {
        throw new TypeError('pattern is too long');
    }
};

/**
 * Escape all magic characters in a glob pattern.
 *
 * If the {@link MinimatchOptions.windowsPathsNoEscape}
 * option is used, then characters are escaped by wrapping in `[]`, because
 * a magic character wrapped in a character class can only be satisfied by
 * that exact character.  In this mode, `\` is _not_ escaped, because it is
 * not interpreted as a magic character, but instead as a path separator.
 *
 * If the {@link MinimatchOptions.magicalBraces} option is used,
 * then braces (`{` and `}`) will be escaped.
 *
 * A leading `#` or `!` is escaped as well, so that the result is never a
 * comment or a negated pattern. In `windowsPathsNoEscape` mode, a leading
 * `!` is written as `@(!)`, because `[!` starts a negated class.
 */
const escape = (s, { windowsPathsNoEscape = false, magicalBraces = false, } = {}) => {
    // don't need to escape +@! because we escape the parens
    // that make those magic, and escaping ! as [!] isn't valid,
    // because [!]] is a valid glob class meaning not ']'.
    // However, at the start of the pattern, '!' negates the pattern and
    // '#' makes it a comment, so the first character is handled below.
    const e = magicalBraces ?
        windowsPathsNoEscape ? s.replace(/[?*()[\]{}]/g, '[$&]')
            : s.replace(/[?*()[\]\\{}]/g, '\\$&')
        : windowsPathsNoEscape ? s.replace(/[?*()[\]]/g, '[$&]')
            : s.replace(/[?*()[\]\\]/g, '\\$&');
    const c = e.charAt(0);
    if (c === '#') {
        return (windowsPathsNoEscape ? '[#]' : '\\#') + e.slice(1);
    }
    if (c === '!') {
        // '[!]' can not be used, because '[!' starts a negated class, and
        // '\' is a path separator in windowsPathsNoEscape mode. '@(!)'
        // matches only '!'. If extglobs are disabled with `noext`, it
        // matches nothing, rather than everything.
        return (windowsPathsNoEscape ? '@(!)' : '\\!') + e.slice(1);
    }
    return e;
};

/**
 * Un-escape a string that has been escaped with {@link escape}.
 *
 * If the {@link MinimatchOptions.windowsPathsNoEscape} option is used, then
 * square-bracket escapes are removed, but not backslash escapes.
 *
 * For example, it will turn the string `'[*]'` into `*`, but it will not
 * turn `'\\*'` into `'*'`, because `\` is a path separator in
 * `windowsPathsNoEscape` mode.
 *
 * When `windowsPathsNoEscape` is not set, then both square-bracket escapes and
 * backslash escapes are removed.
 *
 * Slashes (and backslashes in `windowsPathsNoEscape` mode) cannot be escaped
 * or unescaped.
 *
 * When `magicalBraces` is not set, escapes of braces (`{` and `}`) will not be
 * unescaped.
 */
const unescape = (s, { windowsPathsNoEscape = false, magicalBraces = true, } = {}) => {
    // escape() writes a leading '!' as '@(!)' in windowsPathsNoEscape mode
    if (windowsPathsNoEscape && s.startsWith('@(!)')) {
        return ('!' + unescape(s.slice(4), { windowsPathsNoEscape, magicalBraces }));
    }
    // Skip backslash escapes while finding bracket escapes, without
    // consuming the character before a bracket (which may close the
    // previous escape).
    if (magicalBraces) {
        return windowsPathsNoEscape ?
            s.replace(/\[([^/\\])\]/g, '$1')
            : s
                .replace(/\\.|\[([^/\\])\]/g, (match, value) => value ?? match)
                .replace(/\\([^/])/g, '$1');
    }
    return windowsPathsNoEscape ?
        s.replace(/\[([^/\\{}])\]/g, '$1')
        : s
            .replace(/\\.|\[([^/\\{}])\]/g, (match, value) => value ?? match)
            .replace(/\\([^/{}])/g, '$1');
};

const DEFAULT_BRACE_EXPAND_MAX = 100_000;
const DEFAULT_GLOB_STAR_RECURSION_MAX = 200;
// A limit option must be a finite number. Any other value, such as
// null, NaN or Infinity, is the same as undefined.
const limit = (v) => Number.isFinite(v) ? v : undefined;
// avoid the annoying deprecation flag lol
const AWE_KEY = ('allowWindow' + 'sEscape');
const minimatch = (p, pattern, options) => {
    assertValidPattern(pattern);
    // shortcut: comments match nothing.
    if (!options?.nocomment && pattern.charAt(0) === '#') {
        return false;
    }
    return cachedMinimatch(pattern, options).match(p);
};
// The Minimatch objects that minimatch() used most recently, by options
// and then by pattern. When the cache is full, it becomes the old one,
// and the objects used from the old one are moved back to a new one.
// So it keeps 256 to 512 objects.
// The patterns can come from users, so the cache is also bounded by
// the total weight of the objects (see cacheWeight()), and an object
// that is too heavy is never kept. Otherwise a few unique patterns
// with large brace expansions would fill the heap.
let cache = new Map();
let oldCache = new Map();
let cacheSize = 0;
let cacheTotalWeight = 0;
const cacheMax = 256;
const cacheMaxWeight = 1 << 15;
const cacheMaxEntryWeight = 1 << 12;
// About the memory that a compiled object keeps: the pattern and the
// expanded patterns, of which each row in set is made.
const cacheWeight = (mm) => {
    let w = mm.pattern.length;
    for (const s of mm.globSet) {
        w += s.length + 1;
        if (w > cacheMaxEntryWeight)
            break;
    }
    return w;
};
// 0, 1 or 2 for undefined, falsy or truthy.
const tri = (v) => v === undefined ? 0
    : v ? 2
        : 1;
// The weight of each boolean option's base-3 digit in the key. The
// weights below 24 are for optimizationLevel (1), platform (3) and
// windowsPathsNoEscape (12). tsc fails here if a boolean option is
// not in the list.
const booleanWeights = new Map(Object.keys({
    nobrace: 0,
    nocomment: 0,
    nonegate: 0,
    noglobstar: 0,
    noext: 0,
    nonull: 0,
    partial: 0,
    dot: 0,
    nocase: 0,
    nocaseMagicOnly: 0,
    magicalBraces: 0,
    matchBase: 0,
    flipNegate: 0,
    preserveMultipleSlashes: 0,
    windowsNoMagicRoot: 0,
}).map((k, i) => [k, 24 * 3 ** i]));
// JSON.stringify() only reads own keys, so the key is made from the
// copy that Minimatch gets, which has the inherited keys as its own.
// It writes NaN and Infinity as null, so those get a string with a
// prefix. Each string gets a prefix too, so that it is not equal to
// one of those.
const jsonKey = (o) => JSON.stringify(copyOptions(o), (_, v) => typeof v === 'string' ? 's' + v
    : typeof v === 'number' && !Number.isFinite(v) ? 'n' + v
        : v);
// The cache key for a set of options. It is a number, unless an
// option is set to a value that the number can not show, such as
// normalize or an uncommon platform. Then it is a JSON string.
// The defaults give 0, the same key as no options.
// It only reads the keys that are set, so that the speed does not
// depend on the shape of the options object.
const optionsKey = (o) => {
    let n = 0;
    let wpe = false;
    // inherited keys too, because Minimatch reads them
    // oxlint-disable-next-line guard-for-in
    for (const k in o) {
        const v = o[k];
        switch (k) {
            // the same test as the Minimatch constructor
            case 'windowsPathsNoEscape':
                if (v)
                    wpe = true;
                break;
            case AWE_KEY:
                if (v === false)
                    wpe = true;
                break;
            case 'platform': {
                // the same test as the Minimatch constructor
                const p = v || defaultPlatform;
                if (p === defaultPlatform)
                    break;
                if (p === 'darwin')
                    n += 3;
                else if (p === 'win32')
                    n += 6;
                else if (p === 'linux')
                    n += 9;
                else
                    return jsonKey(o);
                break;
            }
            case 'optimizationLevel':
                // The same tests as Minimatch: 1 when undefined, then >= 2,
                // >= 1, or else 0. The default level 1 adds 0.
                if (v === undefined)
                    break;
                n +=
                    v >= 2 ? 1
                        : v >= 1 ? 0
                            : 2;
                break;
            // the same test as Minimatch: only a finite number is a limit
            case 'braceExpandMax':
                if ((limit(v) ?? DEFAULT_BRACE_EXPAND_MAX) !==
                    DEFAULT_BRACE_EXPAND_MAX) {
                    return jsonKey(o);
                }
                break;
            case 'maxGlobstarRecursion':
                if ((limit(v) ?? DEFAULT_GLOB_STAR_RECURSION_MAX) !==
                    DEFAULT_GLOB_STAR_RECURSION_MAX) {
                    return jsonKey(o);
                }
                break;
            case 'normalize':
                if (v !== undefined)
                    return jsonKey(o);
                break;
            default:
                // unknown keys have no weight
                n += (booleanWeights.get(k) ?? 0) * tri(v);
        }
    }
    return wpe ? n + 12 : n;
};
// A copy, so a later change to the options can not change it. It has
// the inherited keys as its own keys, and no prototype. So Minimatch
// reads from it only the values that optionsKey() read, and a
// `__proto__` key is a plain key.
const copyOptions = (o) => {
    const copy = Object.create(null);
    // oxlint-disable-next-line guard-for-in
    for (const k in o)
        copy[k] = o[k];
    return copy;
};
// Used when there are no options, so that keys inherited from
// Object.prototype are read the same as Minimatch reads them.
const noOptions = {};
const cachedMinimatch = (pattern, options) => {
    options ||= noOptions;
    const key = optionsKey(options);
    let mm = cache.get(key)?.get(pattern);
    if (mm)
        return mm;
    mm =
        oldCache.get(key)?.get(pattern) ??
            new Minimatch(pattern, copyOptions(options));
    const weight = cacheWeight(mm);
    // too big to keep, so it is compiled again each time
    if (weight > cacheMaxEntryWeight)
        return mm;
    if (cacheSize >= cacheMax ||
        cacheTotalWeight + weight > cacheMaxWeight) {
        oldCache = cache;
        cache = new Map();
        cacheSize = 0;
        cacheTotalWeight = 0;
    }
    let byPattern = cache.get(key);
    if (!byPattern)
        cache.set(key, (byPattern = new Map()));
    byPattern.set(pattern, mm);
    cacheSize++;
    cacheTotalWeight += weight;
    return mm;
};
const defaultPlatform = (typeof process === 'object' && process ?
    process.env?.__MINIMATCH_TESTING_PLATFORM__ || process.platform
    // ubq: not measured: tests always run where process exists
    : 'posix');
const path = {
    win32: { sep: '\\' },
    posix: { sep: '/' },
};
const sep = defaultPlatform === 'win32' ? path.win32.sep : path.posix.sep;
minimatch.sep = sep;
const GLOBSTAR = Symbol('globstar **');
minimatch.GLOBSTAR = GLOBSTAR;
const filter = (pattern, options) => {
    let mm;
    return (p) => (mm ??= cachedMinimatch(pattern, options)).match(p);
};
minimatch.filter = filter;
const ext = (a, b = {}) => Object.assign({}, a, b);
const defaults = (def) => {
    if (!def || typeof def !== 'object' || !Object.keys(def).length) {
        return minimatch;
    }
    const orig = minimatch;
    const m = (p, pattern, options = {}) => orig(p, pattern, ext(def, options));
    return Object.assign(m, {
        Minimatch: class Minimatch extends orig.Minimatch {
            constructor(pattern, options = {}) {
                super(pattern, ext(def, options));
            }
            static defaults(options) {
                return orig.defaults(ext(def, options)).Minimatch;
            }
        },
        unescape: (s, options = {}) => orig.unescape(s, ext(def, options)),
        escape: (s, options = {}) => orig.escape(s, ext(def, options)),
        filter: (pattern, options = {}) => orig.filter(pattern, ext(def, options)),
        defaults: (options) => orig.defaults(ext(def, options)),
        braceExpand: (pattern, options = {}) => orig.braceExpand(pattern, ext(def, options)),
        match: (list, pattern, options = {}) => orig.match(list, pattern, ext(def, options)),
        sep: orig.sep,
        GLOBSTAR: GLOBSTAR,
    });
};
minimatch.defaults = defaults;
// Brace expansion:
// a{b,c}d -> abd acd
// a{b,}c -> abc ac
// a{0..3}d -> a0d a1d a2d a3d
// a{b,c{d,e}f}g -> abg acdfg acefg
// a{b,c}d{e,f}g -> abdeg acdeg abdeg abdfg
//
// Invalid sets are not expanded.
// a{2..}b -> a{2..}b
// a{b}c -> a{b}c
const braceExpand = (pattern, options = {}) => {
    assertValidPattern(pattern);
    // Thanks to Yeting Li <https://github.com/yetingli> for
    // improving this regexp to avoid a ReDOS vulnerability.
    if (options.nobrace || !/\{(?:(?!\{).)*\}/.test(pattern)) {
        // shortcut. no need to expand.
        return [pattern];
    }
    // brace-expansion turns each escaped backslash '\\' into a single '\',
    // which then escapes the next character instead, and can turn an
    // escaped magic character (for example '\\\*') into a live one.
    // Double every pair, so an escaped backslash comes back out still
    // escaped. The parity of each run of backslashes is unchanged.
    let p = pattern.replace(/\\\\/g, '\\\\\\\\');
    // brace-expansion does not know about [...] classes. In
    // windowsPathsNoEscape mode, escape() writes a literal brace as '[{]'
    // or '[}]'. Escape the brace for brace-expansion, which removes that
    // backslash again, leaving '[{]' or '[}]'.
    if (options.windowsPathsNoEscape || options[AWE_KEY] === false) {
        p = p.replace(/\[([{}])\]/g, '[\\$1]');
    }
    return expand(p, { max: limit(options.braceExpandMax) });
};
minimatch.braceExpand = braceExpand;
// A numeric range with at least this many values is matched as one
// pattern portion, rather than expanded. For a glob walk, that is
// one directory read, in place of a stat for each value.
const RANGE_MIN = 100;
// a {lo..hi} range that is not escaped, and not a ${...} variable
const rangeRe = /(?<![\\$])\{(-?\d+)\.\.(-?\d+)\}/g;
// true if a range mark in this portion is inside a `!(...)`,
// `*(...)` or `+(...)` extglob. Those repeat or negate their
// contents, so one Matcher for the whole range does not match the
// same strings as the union of one pattern per value. For example,
// `*({1..100})` would match `510` as `5` then `10`, and `!({1..100})`
// would not match `5`, but every expanded pattern except `!(5)` does.
// `@(...)` and `?(...)` are fine: they pick one value at most.
const inRepeatOrNegExt = (portion, mark) => {
    const stack = [];
    for (let i = 0; i < portion.length; i++) {
        const c = portion.charAt(i);
        if (c === '\\') {
            i++;
        }
        else if (c === mark) {
            if (stack.some(t => t !== '@' && t !== '?'))
                return true;
        }
        else if (portion.charAt(i + 1) === '(' && '!?+*@'.includes(c)) {
            stack.push(c);
            i++;
        }
        else if (c === ')') {
            stack.pop();
        }
    }
    return false;
};
const match = (list, pattern, options = {}) => {
    const mm = new Minimatch(pattern, options);
    list = list.filter(f => mm.match(f));
    if (mm.options.nonull && !list.length) {
        list.push(pattern);
    }
    return list;
};
minimatch.match = match;
const globMagic = /[?*]|[+@!]\(.*?\)|\[|\]/;
// Index of the `]` that closes the class that starts at `start`,
// or -1 if it is not closed. Posix classes such as `[:alpha:]` are
// not skipped, so this can find a `]` before the real end. That
// only makes a class look less like a literal.
const classEnd = (pattern, start) => {
    let i = start + 1;
    if (pattern.charAt(i) === '!' || pattern.charAt(i) === '^')
        i++;
    let sawStart = false;
    for (; i < pattern.length; i++) {
        const c = pattern.charAt(i);
        if (c === ']' && sawStart)
            return i;
        sawStart = true;
        if (c === '\\')
            i++;
    }
    return -1;
};
// If a path portion pattern has no magic, return the string it
// matches. Otherwise, return undefined. This can report magic for
// a pattern that is in fact literal (eg, `[]`), but never the
// reverse, so a string result is always safe to compare directly.
const literal = (pattern, noext) => {
    if (!noext && (pattern === '+()' || pattern === '@()'))
        return pattern;
    let lit = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern.charAt(i);
        if (c === '\\') {
            // a trailing \ is a literal \
            lit += pattern.charAt(++i) || c;
        }
        else if (c === '*' || c === '?') {
            return undefined;
        }
        else if (c === '[') {
            const close = classEnd(pattern, i);
            if (close === -1) {
                // not closed, so the [ is a literal
                lit += c;
                continue;
            }
            // a class of one char, such as `[*]` or `[\b]`, is a literal
            let body = pattern.slice(i + 1, close);
            if (body.startsWith('\\'))
                body = body.slice(1);
            if ([...body].length !== 1 || '!^'.includes(pattern.charAt(i + 1))) {
                return undefined;
            }
            lit += body;
            i = close;
        }
        else if (!noext &&
            '+@!'.includes(c) &&
            pattern.charAt(i + 1) === '(' &&
            pattern.includes(')', i + 2)) {
            return undefined;
        }
        else {
            lit += c;
        }
    }
    return lit;
};
// The matching engine compiles and walks extglobs recursively, so a
// path portion with very many extglobs (nested, such as `*(*(*(a)))`,
// or in a row, such as `?(a)?(a)?(a)`) can exhaust the call stack.
// Portions with more than this many extglobs are rejected.
const MAX_EXTGLOBS = 256;
// The number of extglob openers, such as `*(`, in a path portion
// pattern. Chars in a class are counted too, so this can be more than
// the number of extglobs, but never less.
const extglobCount = (pattern) => {
    let n = 0;
    for (let i = 0; i < pattern.length - 1; i++) {
        const c = pattern.charAt(i);
        if (c === '\\') {
            i++;
        }
        else if ('+@!?*'.includes(c) && pattern.charAt(i + 1) === '(') {
            n++;
            i++;
        }
    }
    return n;
};
const assertValidExtglobs = (pattern) => {
    if (extglobCount(pattern) > MAX_EXTGLOBS) {
        throw new TypeError('pattern has too many extglobs');
    }
};
// True if the portion pattern has the same meaning as an alternative
// inside `@(...)`. It must not have a `|` or `)` that is not in a
// closed extglob (those are literal at the top level), an extglob
// that is not closed (the `)` of the `@(...)` would close it), or a
// trailing `\` (it would escape the next `|`). A pattern that is
// only an empty extglob, such as `?()`, is literal on its own, but
// not in `@(...)`. Posix classes such as `[:alpha:]` can hide a `]`
// from classEnd, so patterns with them are not merged.
const extSafe = (pattern) => {
    if (/^[?*+@]\(\)$/.test(pattern) || pattern.includes('[:'))
        return false;
    let depth = 0;
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern.charAt(i);
        if (c === '\\') {
            if (++i === pattern.length)
                return false;
        }
        else if (c === '[') {
            const close = classEnd(pattern, i);
            if (close !== -1)
                i = close;
        }
        else if ('+@!?*'.includes(c) && pattern.charAt(i + 1) === '(') {
            depth++;
            i++;
        }
        else if (c === ')') {
            if (!depth--)
                return false;
        }
        else if (c === '|' && !depth) {
            return false;
        }
    }
    return !depth;
};
// The last path that Minimatch#match split, and its parts. A path is
// often tested against many patterns in a row (such as a list of
// ignore patterns), so this saves splitting it again. The parts are
// never changed, so they can be shared.
let lastSplit;
// The last path that Minimatch#match checked before splitting it. If
// the same path is checked again, it is being tested against many
// patterns, so it is split and the parts are kept for the others.
let lastChecked;
// true if a pattern portion that is not ** matches a path portion.
// An empty path portion only matches an empty pattern portion. A path
// portion never has a `/`, so the Matcher does not need to check it.
const portionMatch = (p, f) => typeof p === 'string' ? f === p : f !== '' && p.testUnchecked(f);
// Where the last portion of a row matches in a path: the start of the
// last portion of the path, or of the one before a trailing `/`. -1 if
// it matches neither.
const endIndex = (p, last, lastStart, prev, prevStart) => portionMatch(p, last) ? lastStart
    : prev !== undefined && portionMatch(p, prev) ? prevStart
        : -1;
const isDots = (p) => p === '.' || p === '..';
// a Windows drive letter portion, like `c:`
const isDrive = (p) => typeof p === 'string' && /^[a-z]:$/i.test(p);
// true for the `UNC` portion of a long UNC root, //?/UNC/host/share
const isLongUNC = (p) => typeof p === 'string' && /^unc$/i.test(p);
// The index of the host in a row or split path that starts with a
// Windows UNC root: 2 for `//host/share`, and 4 for
// `//?/UNC/host/share`. Otherwise -1. `//?/c:` is not one.
const uncHost = (p) => {
    if (p[0] !== '' || p[1] !== '')
        return -1;
    const h = p[2] !== '?' ? 2
        : isLongUNC(p[3]) ? 4
            : -1;
    const host = p[h];
    const share = p[h + 1];
    return (h !== -1 &&
        host !== undefined &&
        host !== '' &&
        host !== GLOBSTAR &&
        share !== undefined &&
        share !== '' &&
        share !== GLOBSTAR) ?
        h
        : -1;
};
// true if ** can walk the path portion: not `.` or `..`, and not a
// dotfile unless `dot` is set
const walkable = (p, dot) => !isDots(p) && (dot || !p.startsWith('.'));
// True if a portion of the path from `start` to `end` can not be
// walked by **: one that starts with `.`, or with `dot`, one that is
// `.` or `..`. `start` is the start of a portion, and `end` is the end
// of the path, or just after a separator.
const dotPortion = (f, start, end, dot, sep) => {
    for (let k = start; k < end;) {
        if (f.charCodeAt(k) === 46) {
            if (!dot)
                return true;
            const n = f.charCodeAt(k + 1) === 46 ? k + 2 : k + 1;
            if (n >= end || isSep(f.charCodeAt(n), sep))
                return true;
        }
        // the start of the next portion, after any run of separators
        const s = nextSep(f, k, sep);
        if (s === -1)
            return false;
        k = s + 1;
        while (k < end && isSep(f.charCodeAt(k), sep))
            k++;
    }
    return false;
};
const isSep = (c, sep) => sep === '/' ? c === 47
    : sep === '\\' ? c === 92
        : c === 47 || c === 92;
// the index of the first separator at or after `from`, or -1
const nextSep = (f, from, sep) => {
    if (sep !== 'both')
        return f.indexOf(sep, from);
    const s = f.indexOf('/', from);
    const b = f.indexOf('\\', from);
    return (s === -1 ? b
        : b === -1 ? s
            : Math.min(s, b));
};
// the index of the last separator at or before `from`, or -1
const lastSep = (f, from, sep) => sep !== 'both' ?
    f.lastIndexOf(sep, from)
    : Math.max(f.lastIndexOf('/', from), f.lastIndexOf('\\', from));
// What parse() returns in place of a Matcher while make() builds and
// merges the rows. Most of the Matchers in rows that are merged would
// never be used, so they are only made for the rows that are left.
const PENDING = {};
class Minimatch {
    options;
    set;
    pattern;
    windowsPathsNoEscape;
    nonegate;
    negate;
    comment;
    empty;
    preserveMultipleSlashes;
    partial;
    globSet;
    globParts;
    nocase;
    isWindows;
    platform;
    windowsNoMagicRoot;
    maxGlobstarRecursion;
    // the path can be checked against the last portion, and the string
    // portions, of each row before it is split. See #canMatch.
    #endCheck;
    #literalCheck;
    // level 2 resolves `.` and `..` portions in the path
    #level2;
    // the unicode normalization form, if any
    #form;
    // the string portions of each row in the set
    #literals = [];
    // the rows that #canMatch can match without splitting the path
    #shapes = [];
    // the rows whose last portion can be checked against the path's
    #endRows = [];
    // brace expansion can make the same portion in many rows, so they
    // share one Matcher, and the states that it caches
    #matchers = new Map();
    // parse() returns PENDING in place of a Matcher
    #pending = false;
    // the char that marks numeric ranges in globSet, if any
    #rangeMark;
    // the GlobstarParts of each pattern row, by start index and partial
    #globstarParts = new WeakMap();
    constructor(pattern, options = {}) {
        assertValidPattern(pattern);
        options = options || {};
        this.options = options;
        this.maxGlobstarRecursion =
            limit(options.maxGlobstarRecursion) ??
                DEFAULT_GLOB_STAR_RECURSION_MAX;
        this.pattern = pattern;
        this.platform = options.platform || defaultPlatform;
        this.isWindows = this.platform === 'win32';
        this.windowsPathsNoEscape =
            !!options.windowsPathsNoEscape || options[AWE_KEY] === false;
        if (this.windowsPathsNoEscape) {
            this.pattern = this.pattern.replace(/\\/g, '/');
        }
        this.preserveMultipleSlashes = !!options.preserveMultipleSlashes;
        this.negate = false;
        this.nonegate = !!options.nonegate;
        this.comment = false;
        this.empty = false;
        this.partial = !!options.partial;
        this.nocase = !!this.options.nocase;
        this.windowsNoMagicRoot =
            options.windowsNoMagicRoot !== undefined ?
                options.windowsNoMagicRoot
                : !!(this.isWindows && this.nocase);
        this.globSet = [];
        this.globParts = [];
        this.set = [];
        this.#endCheck = !this.preserveMultipleSlashes;
        this.#level2 = (options.optimizationLevel ?? 1) >= 2;
        const n = options.normalize;
        this.#form = n === true ? 'NFC' : n || undefined;
        // make the set of Matchers etc.
        this.make();
        // On Windows, the portions of a row up to its drive letter or UNC
        // share are skipped or compared without case, if the path has one
        // too. So the checks only use the portions after it.
        const drives = this.set.map(row => this.#rootIndex(row));
        this.#endRows = this.set.map((row, r) => this.#endCheck && row.length - 1 > drives[r]);
        // with the end check, the last portion is already checked
        this.#literals = this.set.map((row, r) => {
            const end = this.#endRows[r] ? row.length - 1 : row.length;
            const lits = row
                .slice(drives[r] + 1, end)
                .filter((p) => typeof p === 'string' && !!p);
            return [...new Set(lits)];
        });
        this.#literalCheck = this.#literals.some(l => l.length);
        this.#shapes = this.set.map((row, r) => {
            const [p0, p1, p2] = row;
            if (this.#endRows[r] && row.length === 2) {
                if (p0 === GLOBSTAR && p1 !== GLOBSTAR)
                    return 'tail';
            }
            // the basename of a path that is split on / is its last portion,
            // or the one before a trailing /, the same as the end check
            if (this.#endRows[r] &&
                options.matchBase &&
                row.length === 1 &&
                p0 !== GLOBSTAR &&
                p0 !== '') {
                return 'base';
            }
            // the portion must not be a root, or '', which can be a
            // different portion on Windows (where //x paths get an extra '')
            if (!this.#endCheck || drives[r] !== -1)
                return undefined;
            if (row.length === 3 &&
                p0 === GLOBSTAR &&
                p2 === GLOBSTAR &&
                p1 !== GLOBSTAR &&
                p1 !== '' &&
                // the portion between is only matched below this limit
                this.maxGlobstarRecursion > 0) {
                return 'mid';
            }
            if (row.length === 2 &&
                p1 === GLOBSTAR &&
                p0 !== GLOBSTAR &&
                p0 !== '') {
                return 'head';
            }
            return undefined;
        });
    }
    // a string portion of a pattern, normalized if the option is set
    #norm(p) {
        return this.#form ? p.normalize(this.#form) : p;
    }
    // On Windows, the index of the last root portion of a row, as
    // #matchRow finds it: 0 for `c:/...`, 3 for `//?/c:/...` and
    // `//host/share/...`, and 5 for `//?/UNC/host/share/...`. Otherwise
    // -1.
    #rootIndex(row) {
        if (!this.isWindows)
            return -1;
        if (isDrive(row[0]))
            return 0;
        const uncDrive = row[0] === '' && row[1] === '' && row[2] === '?' && isDrive(row[3]);
        if (uncDrive)
            return 3;
        const h = uncHost(row);
        return h === -1 ? -1 : h + 1;
    }
    hasMagic() {
        if (this.options.magicalBraces && this.set.length > 1) {
            return true;
        }
        for (const pattern of this.set) {
            for (const part of pattern) {
                if (typeof part !== 'string')
                    return true;
            }
        }
        return false;
    }
    make() {
        const pattern = this.pattern;
        const options = this.options;
        // empty patterns and comments match nothing.
        if (!options.nocomment && pattern.charAt(0) === '#') {
            this.comment = true;
            return;
        }
        if (!pattern) {
            this.empty = true;
            return;
        }
        // step 1: figure out negation, etc.
        this.parseNegate();
        // step 2: expand braces
        this.globSet = [...new Set(this.#expandBraces())];
        // step 3: now we have a set, so turn each one into a series of
        // path-portion matching patterns.
        // These will be Matchers, except in the case of "**", which is
        // set to the GLOBSTAR object for globstar behavior,
        // and will not contain any / characters
        //
        // First, we preprocess to make the glob pattern sets a bit simpler
        // and deduped.  There are some perf-killing patterns that can cause
        // problems with a glob walk, but we can simplify them down a bit.
        const rawGlobParts = this.globSet.map(s => this.#slashSplit(s));
        this.globParts = this.preprocess(rawGlobParts);
        // glob --> Matchers
        this.#pending = true;
        let set = this.globParts.map((s, _, __) => {
            if (this.isWindows && this.windowsNoMagicRoot) {
                // check if it's a drive or unc path. The root of a long UNC
                // path, //?/UNC/host/share, is 6 portions.
                const n = s[2] === '?' && isLongUNC(s[3]) ? 6 : 4;
                const isUNC = s[0] === '' &&
                    s[1] === '' &&
                    (s[2] === '?' || !globMagic.test(s[2])) &&
                    s.slice(3, n).every(p => !globMagic.test(p));
                const isDrive = /^[a-z]:/i.test(s[0]);
                if (isUNC) {
                    return [
                        ...s.slice(0, n).map(p => this.#norm(p)),
                        ...s.slice(n).map(ss => this.parse(ss)),
                    ];
                }
                else if (isDrive) {
                    return [
                        this.#norm(s[0]),
                        ...s.slice(1).map(ss => this.parse(ss)),
                    ];
                }
            }
            return s.map(ss => this.parse(ss));
        });
        // filter out everything that didn't compile properly.
        this.set = set.filter(s => s.indexOf(false) === -1);
        // do not treat the ? in UNC paths as magic
        if (this.isWindows) {
            for (let i = 0; i < this.set.length; i++) {
                const p = this.set[i];
                if (p[0] === '' &&
                    p[1] === '' &&
                    this.globParts[i][2] === '?' &&
                    (isDrive(p[3]) || isLongUNC(this.globParts[i][3]))) {
                    if (isLongUNC(this.globParts[i][3]))
                        p[3] = 'UNC';
                    p[2] = '?';
                }
            }
        }
        // with noext, `@(...)` would be literal
        if (!options.noext)
            this.mergeRows();
        this.#pending = false;
        this.set.forEach((row, i) => {
            for (let k = 0; k < row.length; k++) {
                if (row[k] === PENDING) {
                    row[k] = this.parse(this.globParts[i][k]);
                }
            }
        });
    }
    // Merge rows that only differ in one portion, where each of them
    // is a Matcher, into one row that matches any of them with
    // `@(a|b|...)`. Then a path is only walked once for all of them,
    // for example with `**/*.{js,ts}`.
    mergeRows() {
        let merged = true;
        while (merged) {
            merged = false;
            // a single row cannot be merged with anything
            if (this.set.length < 2)
                return;
            let keys = this.#mergeKeys();
            const len = Math.max(0, ...this.set.map(r => r.length));
            for (let k = 0; k < len; k++) {
                // the rows that are the same other than at portion k, keyed
                // by the ids of the parts before k and the parts after k,
                // which are at most the number of rows
                const groups = new Map();
                const R = this.set.length + 1;
                this.set.forEach((row, i) => {
                    if (!(row[k] instanceof Matcher || row[k] === PENDING) ||
                        !extSafe(this.globParts[i][k])) {
                        return;
                    }
                    const { pre, suf } = keys[i];
                    const key = pre[k] * R + suf[k + 1];
                    const g = groups.get(key);
                    if (g)
                        g.push(i);
                    else
                        groups.set(key, [i]);
                });
                const drop = new Set();
                for (const g of groups.values()) {
                    if (g.length < 2)
                        continue;
                    const [first, ...rest] = g;
                    const alts = g.map(i => this.globParts[i][k]);
                    const glob = `@(${alts.join('|')})`;
                    // merging is only an optimization, so leave the rows as they
                    // are if the merged portion would have too many extglobs
                    if (extglobCount(glob) > MAX_EXTGLOBS)
                        continue;
                    this.globParts[first][k] = glob;
                    this.set[first][k] = this.parse(glob);
                    for (const i of rest)
                        drop.add(i);
                }
                if (drop.size) {
                    merged = true;
                    this.set = this.set.filter((_, i) => !drop.has(i));
                    this.globParts = this.globParts.filter((_, i) => !drop.has(i));
                    // every merge drops a row, so this happens at most once per row
                    if (this.set.length < 2)
                        return;
                    keys = this.#mergeKeys();
                }
            }
        }
    }
    // For each row, number ids for its prefixes and suffixes, such that
    // pre[k] identifies parts[0..k) and suf[k] identifies parts[k..n).
    // Two rows are the same other than at portion k exactly when they
    // have the same pre[k] and suf[k + 1]. This is linear in the size of
    // the rows, where joining the whole row for every k was quadratic.
    #mergeKeys() {
        const partIds = new Map();
        const ids = this.globParts.map(parts => parts.map(s => {
            let id = partIds.get(s);
            if (id === undefined)
                partIds.set(s, (id = partIds.size));
            return id;
        }));
        // ids are only compared at the same k, so they are numbered per
        // portion, with 0 for the empty prefix or suffix. Then they are
        // at most the number of rows, and id * P + part id is a safe
        // integer key for any set that fits in memory.
        const P = partIds.size;
        const len = Math.max(0, ...ids.map(r => r.length));
        const keys = ids.map(r => ({
            pre: [0],
            suf: new Array(r.length + 1).fill(0),
        }));
        for (let k = 0; k < len; k++) {
            const m = new Map();
            ids.forEach((r, i) => {
                if (k >= r.length)
                    return;
                const { pre } = keys[i];
                const key = pre[k] * P + r[k];
                let id = m.get(key);
                if (id === undefined)
                    m.set(key, (id = m.size + 1));
                pre.push(id);
            });
        }
        for (let k = len - 1; k >= 0; k--) {
            const m = new Map();
            ids.forEach((r, i) => {
                if (k >= r.length)
                    return;
                const { suf } = keys[i];
                const key = suf[k + 1] * P + r[k];
                let id = m.get(key);
                if (id === undefined)
                    m.set(key, (id = m.size + 1));
                suf[k] = id;
            });
        }
        return keys;
    }
    // various transforms to equivalent pattern sets that are
    // faster to process in a filesystem walk.  The goal is to
    // eliminate what we can, and push all ** patterns as far
    // to the right as possible, even if it increases the number
    // of patterns that we have to process.
    preprocess(globParts) {
        // if we're not in globstar mode, then turn ** into *
        if (this.options.noglobstar) {
            for (const partset of globParts) {
                for (let j = 0; j < partset.length; j++) {
                    if (partset[j] === '**') {
                        partset[j] = '*';
                    }
                }
            }
        }
        const { optimizationLevel = 1 } = this.options;
        if (optimizationLevel >= 2) {
            // aggressive optimization for the purpose of fs walking
            globParts = this.firstPhasePreProcess(globParts);
            globParts = this.secondPhasePreProcess(globParts);
        }
        else if (optimizationLevel >= 1) {
            // just basic optimizations to remove some .. parts
            globParts = this.levelOneOptimize(globParts);
        }
        else {
            // just collapse multiple ** portions into one
            globParts = this.adjascentGlobstarOptimize(globParts);
        }
        return globParts;
    }
    // just get rid of adjascent ** portions
    adjascentGlobstarOptimize(globParts) {
        return globParts.map(parts => {
            let gs = -1;
            while (-1 !== (gs = parts.indexOf('**', gs + 1))) {
                let i = gs;
                while (parts[i + 1] === '**') {
                    i++;
                }
                if (i !== gs) {
                    parts.splice(gs, i - gs);
                }
            }
            return parts;
        });
    }
    // get rid of adjascent ** and resolve .. portions
    levelOneOptimize(globParts) {
        return globParts.map(parts => {
            // .. can not remove the root of a Windows path
            const root = this.#rootIndex(parts) + 1;
            parts = parts.reduce((set, part) => {
                const prev = set[set.length - 1];
                if (part === '**' && prev === '**') {
                    return set;
                }
                if (part === '..') {
                    if (set.length > root &&
                        prev &&
                        prev !== '..' &&
                        prev !== '.' &&
                        prev !== '**') {
                        set.pop();
                        return set;
                    }
                }
                set.push(part);
                return set;
            }, []);
            return parts.length === 0 ? [''] : parts;
        });
    }
    // Check the path against each row before it is split. 'no' if no
    // row can match, so it does not need to be split. 'yes' if a row of
    // `**` and one more portion matches. 'maybe' if it must be split to
    // know. None of this applies with partial, where the path can end
    // before the row does.
    //
    // On Windows, `\` is a separator in the path too, and the portions of
    // a row up to its drive letter or UNC share are not checked (see
    // #rootIndex).
    //
    // Each string portion of a row must be a portion of the path, so the
    // path must contain it. Level 2 can only take portions out of the
    // path, so this is still true then.
    //
    // The last portion of a row must match the last portion of the path,
    // or the one before a trailing `/` (as a/* and a/**/* match a/b/).
    // This does not apply to rows that end in **, rows that end in a
    // root, or preserveMultipleSlashes (which can leave more
    // than one '' at the end). At level 2, it does not apply if that
    // portion is `.` or `..`, which can be
    // resolved away. Level 2 only takes other portions out of the
    // middle of the path.
    //
    // A row of `**/x` then matches if the ** can walk the portions
    // before the one that x matches, the same as #matchGlobstar. At
    // level 2, this is only known if none of them are `.` or `..`, so
    // that the path does not change when it is resolved.
    #canMatch(f) {
        const sep = !this.isWindows || !f.includes('\\') ? '/'
            : f.includes('/') ? 'both'
                : '\\';
        // the portions that f.split(/\/+/) would end with, and where they
        // start in f, found when a row needs them. `ends` is 0 until they
        // are found, then 1, or -1 if they can not be used.
        let ends = this.#endCheck ? 0 : -1;
        let last = '';
        let lastStart = 0;
        let prev;
        let prevStart = 0;
        const dot = !!this.options.dot;
        // A string compare is cheaper than includes(), and a Matcher test
        // costs more, so the cheaper check goes first.
        ROWS: for (let r = 0; r < this.set.length; r++) {
            const row = this.set[r];
            const p = row[row.length - 1];
            let end = ends !== -1 && this.#endRows[r] && p !== GLOBSTAR;
            if (end && ends === 0) {
                const i = lastSep(f, f.length, sep);
                lastStart = i + 1;
                last = f.slice(lastStart);
                if (last === '' && i >= 0) {
                    let j = i;
                    while (j > 0 && isSep(f.charCodeAt(j - 1), sep))
                        j--;
                    prevStart = j === 0 ? 0 : lastSep(f, j - 1, sep) + 1;
                    prev = f.slice(prevStart, j);
                }
                const resolves = this.#level2 &&
                    (isDots(last) ||
                        (last === '' && prev !== undefined && isDots(prev)));
                ends = resolves ? -1 : 1;
                end = !resolves;
            }
            let tailStart = -1;
            if (end && typeof p === 'string') {
                tailStart = endIndex(p, last, lastStart, prev, prevStart);
                if (tailStart === -1)
                    continue;
            }
            if (this.#literalCheck) {
                for (const l of this.#literals[r]) {
                    if (!f.includes(l))
                        continue ROWS;
                }
            }
            if (end && typeof p === 'object') {
                tailStart = endIndex(p, last, lastStart, prev, prevStart);
                if (tailStart === -1)
                    continue;
            }
            const shape = this.#shapes[r];
            if (shape === 'base' && end)
                return 'yes';
            if (shape === 'tail' && end) {
                if (this.#level2 && dotPortion(f, 0, tailStart, true, sep)) {
                    return 'maybe';
                }
                if (!dotPortion(f, 0, tailStart, dot, sep))
                    return 'yes';
                continue;
            }
            if (shape === 'mid' || shape === 'head') {
                const m = this.#walk(f, row, shape === 'head', dot, sep);
                if (m !== 'no')
                    return m;
                continue;
            }
            return 'maybe';
        }
        return 'no';
    }
    // Match a row of a known shape against the split path, the same as
    // #matchGlobstar and #matchGlobStarBodySections do. None of these
    // rows have a drive letter, so they start at the first portion.
    #matchShape(file, row, shape) {
        const dot = !!this.options.dot;
        const n = file.length;
        if (shape === 'head') {
            // x, then at least one portion that ** can walk
            if (n < 2 || !portionMatch(row[0], file[0])) {
                return false;
            }
            for (let i = 1; i < n; i++)
                if (!walkable(file[i], dot))
                    return false;
            return true;
        }
        const x = row[1];
        if (shape === 'tail') {
            // x is the last portion, or the one before a trailing ''
            let t = n - 1;
            if (!portionMatch(x, file[t])) {
                if (file[t] !== '' || n === 1 || !portionMatch(x, file[--t])) {
                    return false;
                }
            }
            for (let i = 0; i < t; i++)
                if (!walkable(file[i], dot))
                    return false;
            return true;
        }
        // mid: the first x that ** can walk to, with a portion after it,
        // and ** can walk all of those
        for (let k = 0; k < n; k++) {
            if (portionMatch(x, file[k]) && k + 1 < n) {
                let i = k + 1;
                while (i < n && walkable(file[i], dot))
                    i++;
                if (i === n)
                    return true;
            }
            if (!walkable(file[k], dot))
                return false;
        }
        return false;
    }
    // Match a row of `**/x/**` or `x/**` against the path, the same as
    // #matchGlobstar and #matchGlobStarBodySections do once it is split.
    // x must match a portion (the first one, for `x/**`), the ** before
    // it must be able to walk the portions before that one, and there
    // must be a portion after it, which the ** after it can walk. At
    // level 2, this is only known if no portion is `.` or `..`.
    #walk(f, row, head, dot, sep) {
        if (this.#level2 && dotPortion(f, 0, f.length, true, sep))
            return 'maybe';
        const x = row[head ? 0 : 1];
        // the last portion has none after it, so it can not be x
        let s = 0;
        for (let e = nextSep(f, s, sep); e !== -1; e = nextSep(f, s, sep)) {
            // the start of the next portion
            let next = e + 1;
            while (next < f.length && isSep(f.charCodeAt(next), sep))
                next++;
            const hit = typeof x === 'string' ?
                e - s === x.length && f.startsWith(x, s)
                : e > s && x.testUnchecked(f.slice(s, e));
            if (hit && !dotPortion(f, next, f.length, dot, sep))
                return 'yes';
            if (head || dotPortion(f, s, next, dot, sep))
                return 'no';
            s = next;
        }
        return 'no';
    }
    // the last split, if it was the same path with the same split
    // settings
    #cachedSplit(f) {
        const last = lastSplit;
        return (last?.f === f &&
            last.isWindows === this.isWindows &&
            last.preserveMultipleSlashes === this.preserveMultipleSlashes &&
            last.normalize === this.#form) ?
            last
            : undefined;
    }
    // split a path for match(), and keep the parts for the next call
    #split(f) {
        const { isWindows, preserveMultipleSlashes } = this;
        // windows: need to use /, not \
        let parts = this.#slashSplit(isWindows ? f.split('\\').join('/') : f);
        // normalize each portion, so that a char that normalizes to `/`
        // does not make a new portion
        const normalize = this.#form;
        if (normalize)
            parts = parts.map(p => p.normalize(normalize));
        lastSplit = {
            f,
            isWindows,
            preserveMultipleSlashes,
            normalize,
            parts,
        };
        return lastSplit;
    }
    // resolve `.` and `..` portions of a path, for level 2
    #levelTwoFileOptimize(file) {
        // work on a copy, so that the cached parts do not change
        const parts = [...file];
        let didSomething = false;
        do {
            didSomething = false;
            // <pre>/<e>/<rest> -> <pre>/<rest>
            if (!this.preserveMultipleSlashes) {
                for (let i = 1; i < parts.length - 1; i++) {
                    const p = parts[i];
                    // don't squeeze out UNC patterns
                    if (i === 1 && p === '' && parts[0] === '')
                        continue;
                    if (p === '.' || p === '') {
                        didSomething = true;
                        parts.splice(i, 1);
                        i--;
                    }
                }
                if (parts[0] === '.' &&
                    parts.length === 2 &&
                    (parts[1] === '.' || parts[1] === '')) {
                    didSomething = true;
                    parts.pop();
                }
            }
            // <pre>/<p>/../<rest> -> <pre>/<rest>
            // .. can not remove the root of a Windows path
            const root = this.#rootIndex(parts) + 1;
            let dd = root;
            while (-1 !== (dd = parts.indexOf('..', dd + 1))) {
                const p = parts[dd - 1];
                if (p && p !== '.' && p !== '..' && p !== '**') {
                    didSomething = true;
                    parts.splice(dd - 1, 2);
                    dd = Math.max(dd - 2, root);
                }
            }
        } while (didSomething);
        return parts.length === 0 ? [''] : parts;
    }
    // First phase: single-pattern processing
    // <pre> is 1 or more portions
    // <rest> is 1 or more portions
    // <p> is any portion other than ., .., '', or **
    // <e> is . or ''
    //
    // **/.. is *brutal* for filesystem walking performance, because
    // it effectively resets the recursive walk each time it occurs,
    // and ** cannot be reduced out by a .. pattern part like a regexp
    // or most strings (other than .., ., and '') can be.
    //
    // <pre>/**/../<p>/<p>/<rest> -> {<pre>/../<p>/<p>/<rest>,<pre>/**/<p>/<p>/<rest>}
    // <pre>/<e>/<rest> -> <pre>/<rest>
    // <pre>/<p>/../<rest> -> <pre>/<rest>
    // **/**/<rest> -> **/<rest>
    //
    // **/*/<rest> -> */**/<rest> <== not valid because ** doesn't follow
    // this WOULD be allowed if ** did follow symlinks, or * didn't
    firstPhasePreProcess(globParts) {
        // each **/.. split doubles the patterns, and adds a copy of the
        // whole pattern. Throw if either gets too large. A partial split
        // would match some paths and not others, depending on which rows
        // the pass reached first.
        const braceExpandMax = limit(this.options.braceExpandMax) ?? DEFAULT_BRACE_EXPAND_MAX;
        let splitCells = 0;
        const maxSplitCells = 1_000_000;
        let didSomething = false;
        do {
            didSomething = false;
            // <pre>/**/../<p>/<p>/<rest> -> {<pre>/../<p>/<p>/<rest>,<pre>/**/<p>/<p>/<rest>}
            for (let parts of globParts) {
                let gs = -1;
                while (-1 !== (gs = parts.indexOf('**', gs + 1))) {
                    let gss = gs;
                    while (parts[gss + 1] === '**') {
                        // <pre>/**/**/<rest> -> <pre>/**/<rest>
                        gss++;
                    }
                    // eg, if gs is 2 and gss is 4, that means we have 3 **
                    // parts, and can remove 2 of them.
                    if (gss > gs) {
                        parts.splice(gs + 1, gss - gs);
                    }
                    let next = parts[gs + 1];
                    const p = parts[gs + 2];
                    const p2 = parts[gs + 3];
                    if (next !== '..')
                        continue;
                    if (!p ||
                        p === '.' ||
                        p === '..' ||
                        !p2 ||
                        p2 === '.' ||
                        p2 === '..') {
                        continue;
                    }
                    // Check before changing parts or allocating the new row.
                    const addedCells = parts.length - 1;
                    if (globParts.length >= braceExpandMax ||
                        splitCells + addedCells > maxSplitCells) {
                        throw new RangeError(`optimizationLevel 2: too many patterns from '**/..'`);
                    }
                    didSomething = true;
                    // edit parts in place, and push the new one
                    parts.splice(gs, 1);
                    const other = parts.slice(0);
                    other[gs] = '**';
                    splitCells += addedCells;
                    globParts.push(other);
                    gs--;
                }
                // <pre>/<e>/<rest> -> <pre>/<rest>
                if (!this.preserveMultipleSlashes) {
                    for (let i = 1; i < parts.length - 1; i++) {
                        const p = parts[i];
                        // don't squeeze out UNC patterns
                        if (i === 1 && p === '' && parts[0] === '')
                            continue;
                        if (p === '.' || p === '') {
                            didSomething = true;
                            parts.splice(i, 1);
                            i--;
                        }
                    }
                    if (parts[0] === '.' &&
                        parts.length === 2 &&
                        (parts[1] === '.' || parts[1] === '')) {
                        didSomething = true;
                        parts.pop();
                    }
                }
                // <pre>/<p>/../<rest> -> <pre>/<rest>
                // .. can not remove the root of a Windows path
                const root = this.#rootIndex(parts) + 1;
                let dd = root;
                while (-1 !== (dd = parts.indexOf('..', dd + 1))) {
                    const p = parts[dd - 1];
                    if (p && p !== '.' && p !== '..' && p !== '**') {
                        didSomething = true;
                        const needDot = dd === 1 && parts[dd + 1] === '**';
                        const splin = needDot ? ['.'] : [];
                        parts.splice(dd - 1, 2, ...splin);
                        if (parts.length === 0)
                            parts.push('');
                        dd = Math.max(dd - 2, root);
                    }
                }
            }
        } while (didSomething);
        return globParts;
    }
    // second phase: multi-pattern dedupes
    // {<pre>/<rest>,<pre>/<rest>} -> <pre>/<rest>
    // {<pre>/*/<rest>,<pre>/<p>/<rest>} -> <pre>/*/<rest>
    secondPhasePreProcess(globParts) {
        const keys = new Set();
        const rows = globParts.filter(parts => {
            const key = parts.join('/');
            if (keys.has(key))
                return false;
            keys.add(key);
            return true;
        });
        // A row is covered by another row that has `*` at some positions,
        // and is the same at all others. Collect each distinct set of `*`
        // positions, then look up each row with `*` put at those positions.
        const stars = new Map();
        for (const parts of rows) {
            const s = [];
            for (let i = 0; i < parts.length; i++) {
                if (parts[i] === '*')
                    s.push(i);
            }
            if (s.length)
                stars.set(s.join(','), s);
        }
        // Each row is checked against each set of `*` positions, so skip
        // this if there are too many. The patterns match the same paths
        // either way.
        if (!stars.size || rows.length * stars.size > 100_000)
            return rows;
        const { dot } = this.options;
        return rows.filter(parts => {
            for (const s of stars.values()) {
                if (s[s.length - 1] >= parts.length)
                    continue;
                const c = [...parts];
                let ok = true;
                let changed = false;
                for (const i of s) {
                    const p = parts[i];
                    if (p === '*')
                        continue;
                    if (!p || p === '**' || (!dot && p.startsWith('.'))) {
                        ok = false;
                        break;
                    }
                    c[i] = '*';
                    changed = true;
                }
                if (ok && changed && keys.has(c.join('/')))
                    return false;
            }
            return true;
        });
    }
    parseNegate() {
        if (this.nonegate)
            return;
        const pattern = this.pattern;
        let negate = false;
        let negateOffset = 0;
        for (let i = 0; i < pattern.length && pattern.charAt(i) === '!'; i++) {
            negate = !negate;
            negateOffset++;
        }
        if (negateOffset)
            this.pattern = pattern.slice(negateOffset);
        this.negate = negate;
    }
    // Match the parts of a path against one row of the set. `resolved`
    // is the parts after level 2 resolves `.` and `..` in them, or the
    // same parts below level 2. Set partial to true to test if, for
    // example, "/a/b" matches the start of "/*/b/*/d". Partial means, if
    // you run out of file before you run out of pattern, then that's
    // fine, as long as all the parts match.
    #matchRow(file, resolved, pattern, partial) {
        let fileStartIndex = 0;
        let patternStartIndex = 0;
        // UNC paths like //?/X:/... can match X:/... and vice versa, and
        // //?/UNC/host/share/... can match //host/share/... and vice versa.
        // Drive letters in absolute drive or unc paths, and the host and
        // share of UNC paths, are always compared case-insensitively.
        const fh = this.isWindows ? uncHost(resolved) : -1;
        const ph = fh === -1 ? -1 : uncHost(pattern);
        if (ph !== -1) {
            const host = pattern[ph];
            const share = pattern[ph + 1];
            if (typeof host !== 'string' || typeof share !== 'string') {
                // a host or share with magic is matched as usual
                fileStartIndex = fh;
                patternStartIndex = ph;
            }
            else if (resolved[fh].toLowerCase() === host.toLowerCase() &&
                resolved[fh + 1].toLowerCase() === share.toLowerCase()) {
                fileStartIndex = fh + 2;
                patternStartIndex = ph + 2;
            }
        }
        else if (this.isWindows) {
            const fileDrive = typeof file[0] === 'string' && /^[a-z]:$/i.test(file[0]);
            const fileUNC = !fileDrive &&
                file[0] === '' &&
                file[1] === '' &&
                file[2] === '?' &&
                /^[a-z]:$/i.test(file[3]);
            const patternDrive = typeof pattern[0] === 'string' && /^[a-z]:$/i.test(pattern[0]);
            const patternUNC = !patternDrive &&
                pattern[0] === '' &&
                pattern[1] === '' &&
                pattern[2] === '?' &&
                typeof pattern[3] === 'string' &&
                /^[a-z]:$/i.test(pattern[3]);
            const fdi = fileUNC ? 3
                : fileDrive ? 0
                    : undefined;
            const pdi = patternUNC ? 3
                : patternDrive ? 0
                    : undefined;
            if (typeof fdi === 'number' && typeof pdi === 'number') {
                const [fd, pd] = [
                    file[fdi],
                    pattern[pdi],
                ];
                // the drives match, so start matching after them
                if (fd.toLowerCase() === pd.toLowerCase()) {
                    patternStartIndex = pdi + 1;
                    fileStartIndex = fdi + 1;
                }
            }
        }
        // the drive letters are found in the parts before level 2 resolves
        // them, and the match uses the resolved parts
        file = resolved;
        if (pattern.includes(GLOBSTAR)) {
            return this.#matchGlobstar(file, pattern, partial, fileStartIndex, patternStartIndex);
        }
        return this.#matchOne(file, pattern, partial, fileStartIndex, patternStartIndex);
    }
    #matchGlobstar(file, pattern, partial, fileIndex, patternIndex) {
        const { head, body, tail, segments } = this.#getGlobstarParts(pattern, partial, patternIndex);
        // check the head, from the current file/pattern index.
        if (head.length) {
            const headEnd = fileIndex + head.length;
            if (!this.#matchOne(file, head, partial, fileIndex, 0, headEnd)) {
                return false;
            }
            fileIndex += head.length;
            patternIndex += head.length;
        }
        // now we know the head matches!
        // if the last portion is not empty, it MUST match the end
        // check the tail
        let fileTailMatch = 0;
        if (tail.length) {
            // if head + tail > file, then we cannot possibly match
            if (tail.length + fileIndex > file.length)
                return false;
            // try to match the tail
            let tailStart = file.length - tail.length;
            if (this.#matchOne(file, tail, partial, tailStart, 0)) {
                fileTailMatch = tail.length;
            }
            else {
                // affordance for stuff like a/**/* matching a/b/
                // if the last file portion is '', and there's more to the pattern
                // then try without the '' bit.
                if (file[file.length - 1] !== '' ||
                    fileIndex + tail.length === file.length) {
                    return false;
                }
                tailStart--;
                if (!this.#matchOne(file, tail, partial, tailStart, 0)) {
                    return false;
                }
                fileTailMatch = tail.length + 1;
            }
        }
        // now we know the tail matches!
        // the middle is zero or more portions wrapped in **, possibly
        // containing more ** sections.
        // so a/**/b/**/c/**/d has become **/b/**/c/**
        // if it's empty, it means a/**/b, just verify we have no bad dots
        // if there's no tail, so it ends on /**, then we must have *something*
        // after the head, or it's not a matc
        if (!body.length) {
            let sawSome = !!fileTailMatch;
            for (let i = fileIndex; i < file.length - fileTailMatch; i++) {
                const f = String(file[i]);
                sawSome = true;
                if (f === '.' ||
                    f === '..' ||
                    (!this.options.dot && f.startsWith('.'))) {
                    return false;
                }
            }
            // in partial mode, we just need to get past all file parts
            return partial || sawSome;
        }
        // now we know that there's one or more body sections, which can
        // be matched anywhere from the 0 index (because the head was pruned)
        // through to the length-fileTailMatch index.
        return !!this.#matchGlobStarBodySections(file, segments, file.length - fileTailMatch, fileIndex, 0, partial, 0, !!fileTailMatch, new Array(segments.length).fill(-1));
    }
    // Split the pattern into head, tail, and middle of ** delimited
    // parts. The tail has to be at the end, and the others just have to
    // be found in order from the head. These only depend on the pattern
    // row, so they are kept for the next path.
    #getGlobstarParts(pattern, partial, patternIndex) {
        let byStart = this.#globstarParts.get(pattern);
        if (!byStart) {
            byStart = [];
            this.#globstarParts.set(pattern, byStart);
        }
        const key = patternIndex * 2 + (partial ? 1 : 0);
        const found = byStart[key];
        if (found)
            return found;
        const firstgs = pattern.indexOf(GLOBSTAR, patternIndex);
        const lastgs = pattern.lastIndexOf(GLOBSTAR);
        const head = pattern.slice(patternIndex, firstgs);
        const body = pattern.slice(firstgs + 1, partial ? undefined : lastgs);
        const tail = partial ? [] : pattern.slice(lastgs + 1);
        // split the body up into sections, and note the number of
        // portions that must come after the start of each one
        const segments = [[[], 0]];
        let current = segments[0];
        let nonGsParts = 0;
        const nonGsPartsSums = [0];
        for (const b of body) {
            if (b === GLOBSTAR) {
                nonGsPartsSums.push(nonGsParts);
                current = [[], 0];
                segments.push(current);
            }
            else {
                current[0].push(b);
                nonGsParts++;
            }
        }
        // the portions in this section and the ones after it
        segments.forEach((b, i) => {
            b[1] = nonGsParts - nonGsPartsSums[i];
        });
        const parts = { head, body, tail, segments };
        byStart[key] = parts;
        return parts;
    }
    // return false for "nope, not matching"
    // return null for "not matching, cannot keep trying"
    #matchGlobStarBodySections(file, 
    // pattern section, and the portions that it and the rest need
    bodySegments, 
    // the end of the file portions that the body can match
    fileLength, fileIndex, bodyIndex, partial, globStarDepth, sawTail, 
    // for each body segment, the last file index that a walk has
    // already tried it at, or -1. A walk from a place does the same no
    // matter how it got there, and it only comes back if it found no
    // match, so a walk that gets to one stops. The walks of a segment
    // only go forward: each walk of the one before it tries it at
    // later places, and starts after the places that walk tried. So
    // the places it was tried at are the ones up to this index.
    tried) {
        // take the first body segment, and walk from fileIndex to its "after"
        // value at the end
        // If it doesn't match at that position, we increment, until we hit
        // that final possible position, and give up.
        // If it does match, then advance and try to rest.
        // If any of them fail we keep walking forward.
        // this is still a bit recursively painful, but it's more constrained
        // than previous implementations, because we never test something that
        // can't possibly be a valid matching condition.
        const bs = bodySegments[bodyIndex];
        if (!bs) {
            // with partial, the body is the rest of the pattern, so it
            // matches if no portions are left, or only the '' of a trailing
            // / (as a/* matches a/b/). A ** at the end walks them as its own
            // empty section.
            if (partial) {
                return (fileIndex >= fileLength ||
                    (fileIndex === fileLength - 1 && file[fileIndex] === ''));
            }
            // just make sure that there's no bad dots before the tail
            for (let i = fileIndex; i < fileLength; i++) {
                sawTail = true;
                const f = file[i];
                if (f === '.' ||
                    f === '..' ||
                    (!this.options.dot && f.startsWith('.'))) {
                    return false;
                }
            }
            return sawTail;
        }
        // have a non-globstar body section to test, up to the last index
        // where it can start
        const [body, need] = bs;
        // with partial, the path can end before the body does
        const after = partial ? fileLength : fileLength - need;
        while (fileIndex <= after) {
            if (fileIndex <= tried[bodyIndex])
                return false;
            tried[bodyIndex] = fileIndex;
            const m = this.#matchOne(file, body, partial, fileIndex, 0, fileIndex + body.length);
            // if limit exceeded, no match. intentional false negative,
            // acceptable break in correctness for security.
            if (m && globStarDepth < this.maxGlobstarRecursion) {
                // match! see if the rest match. if so, we're done!
                const sub = this.#matchGlobStarBodySections(file, bodySegments, fileLength, fileIndex + body.length, bodyIndex + 1, partial, globStarDepth + 1, sawTail, tried);
                if (sub !== false) {
                    return sub;
                }
            }
            // the ** does not walk past the last place the body can start
            if (fileIndex === after)
                break;
            const f = file[fileIndex];
            if (f === '.' ||
                f === '..' ||
                (!this.options.dot && f.startsWith('.'))) {
                return false;
            }
            fileIndex++;
        }
        // walked off. no point continuing
        return partial || null;
    }
    #matchOne(file, pattern, partial, fileIndex, patternIndex, 
    // only match the file portions before this index
    fileEnd = file.length) {
        let fi;
        let pi;
        let pl;
        let fl;
        for (fi = fileIndex,
            pi = patternIndex,
            fl = Math.min(fileEnd, file.length),
            pl = pattern.length; fi < fl && pi < pl; fi++, pi++) {
            let p = pattern[pi];
            let f = file[fi];
            // ubq: not measured: should be impossible
            if (p === false || p === GLOBSTAR) {
                return false;
            }
            // something other than **
            // non-magic patterns just have to match exactly
            // patterns with magic have been turned into Matchers.
            if (!portionMatch(p, f))
                return false;
        }
        // Note: ending in / means that we'll get a final ""
        // at the end of the pattern.  This can only match a
        // corresponding "" at the end of the file.
        // If the file ends in /, then it can only match a
        // a pattern that ends in /, unless the pattern just
        // doesn't have any more for it. But, a/b/ should *not*
        // match "a/b/*", even though * can match "", except in
        // partial mode, where it might simply not be reached yet.
        // However, a/b/ should still satisfy a/*
        // now either we fell off the end of the pattern, or we're done.
        if (fi === fl && pi === pl) {
            // ran out of pattern and filename at the same time.
            // an exact hit!
            return true;
        }
        else if (fi === fl) {
            // ran out of file, but still had pattern left.
            // this is ok if we're doing the match as part of
            // a glob fs traversal.
            return partial;
        }
        else if (pi === pl) {
            // ran out of pattern, still have file left.
            // this is only acceptable if we're on the very last
            // empty segment of a file with a trailing slash.
            // a/* should match a/b/
            return fi === fl - 1 && file[fi] === '';
        }
        else {
            // ubq: not measured: should be unreachable
            throw new Error('wtf?');
        }
    }
    braceExpand() {
        return braceExpand(this.pattern, this.options);
    }
    // Expand braces, except numeric ranges such as {0..999} with at
    // least RANGE_MIN values. Each of those stays in its pattern as
    // `<mark>0..999<mark>`, for the Matcher to test. If a range might
    // be inside a [...] class, expand all of them instead.
    #expandBraces() {
        const { pattern } = this;
        if (this.options.nobrace)
            return this.braceExpand();
        let code = 0xe000;
        while (pattern.includes(String.fromCharCode(code))) {
            if (++code > 0xf8ff)
                return this.braceExpand();
        }
        const mark = String.fromCharCode(code);
        let found = false;
        const marked = pattern.replace(rangeRe, (m, lo, hi) => {
            const a = Number(lo);
            const b = Number(hi);
            if (!Number.isSafeInteger(a) ||
                !Number.isSafeInteger(b) ||
                Math.abs(a - b) + 1 < RANGE_MIN) {
                return m;
            }
            found = true;
            return `${mark}${lo}..${hi}${mark}`;
        });
        if (!found)
            return this.braceExpand();
        const set = braceExpand(marked, this.options);
        for (const p of set) {
            for (const portion of p.split('/')) {
                const c = portion.indexOf('[');
                if (c !== -1 && c < portion.lastIndexOf(mark)) {
                    return this.braceExpand();
                }
                if (!this.options.noext && inRepeatOrNegExt(portion, mark)) {
                    return this.braceExpand();
                }
            }
        }
        this.#rangeMark = mark;
        return set;
    }
    parse(pattern) {
        assertValidPattern(pattern);
        const options = this.options;
        // shortcuts
        if (pattern === '**')
            return GLOBSTAR;
        if (pattern === '')
            return '';
        const { nocase, nocaseMagicOnly, noext = false, dot, normalize, } = options;
        const rangeMark = this.#rangeMark;
        const lit = rangeMark && pattern.includes(rangeMark) ?
            undefined
            : literal(pattern, noext);
        // in nocase mode, a literal with cased chars still needs a
        // Matcher, unless nocaseMagicOnly is set.
        if (lit !== undefined &&
            !(nocase &&
                !nocaseMagicOnly &&
                pattern.toUpperCase() !== pattern.toLowerCase())) {
            return this.#norm(lit);
        }
        if (this.#pending)
            return PENDING;
        let m = this.#matchers.get(pattern);
        if (!m) {
            if (!noext)
                assertValidExtglobs(pattern);
            m = new Matcher(pattern, {
                nocase,
                noext,
                dot,
                normalize,
                ...(rangeMark && { rangeMark }),
            });
            this.#matchers.set(pattern, m);
        }
        return m;
    }
    #slashSplit(p) {
        // if p starts with // on windows, we preserve that
        // so that UNC paths aren't broken.  Otherwise, any number of
        // / characters are coalesced into one, unless
        // preserveMultipleSlashes is set to true.
        if (this.preserveMultipleSlashes) {
            return p.split('/');
        }
        else if (this.isWindows && /^\/\/[^/]+/.test(p)) {
            // add an extra '' for the one we lose
            return ['', ...p.split(/\/+/)];
        }
        else {
            return p.split(/\/+/);
        }
    }
    match(f, partial = this.partial) {
        // short-circuit in the case of busted things.
        // comments, etc.
        if (this.comment) {
            return false;
        }
        if (this.empty) {
            return f === '';
        }
        if (f === '/' && partial) {
            return true;
        }
        const options = this.options;
        // treat the test path as a set of pathparts. If it was not just
        // split or checked, check that it can match before splitting it.
        let split = this.#cachedSplit(f);
        if (!split) {
            // the checks look at the path as given, so not if it is
            // normalized
            if (!partial &&
                !this.#form &&
                (this.#endCheck || this.#literalCheck) &&
                lastChecked !== f) {
                lastChecked = f;
                const can = this.#canMatch(f);
                if (can === 'no')
                    return options.flipNegate ? false : this.negate;
                if (can === 'yes')
                    return options.flipNegate ? true : !this.negate;
            }
            split = this.#split(f);
        }
        const ff = split.parts;
        // the parts after level 2 resolves them, kept for the next pattern
        // that tests the same path
        const resolved = this.#level2 ?
            (split.resolved ??= this.#levelTwoFileOptimize(ff))
            : ff;
        // just ONE of the pattern sets in this.set needs to match
        // in order for it to be valid.  If negating, then just one
        // match means that we have failed.
        // Either way, return on the first hit.
        const set = this.set;
        // Find the basename of the path by looking for the last non-empty segment
        let filename = ff[ff.length - 1];
        if (!filename) {
            for (let i = ff.length - 2; !filename && i >= 0; i--) {
                filename = ff[i];
            }
        }
        for (let r = 0; r < set.length; r++) {
            const pattern = set[r];
            const shape = partial ? undefined : this.#shapes[r];
            // level 2 does not change a path of one portion
            const hit = shape === 'base' ?
                portionMatch(pattern[0], filename)
                : shape ? this.#matchShape(resolved, pattern, shape)
                    : options.matchBase && pattern.length === 1 ?
                        this.#matchRow([filename], [filename], pattern, partial)
                        : this.#matchRow(ff, resolved, pattern, partial);
            if (hit) {
                if (options.flipNegate) {
                    return true;
                }
                return !this.negate;
            }
        }
        // didn't get any hits.  this is success if it's a negative
        // pattern, failure otherwise.
        if (options.flipNegate) {
            return false;
        }
        return this.negate;
    }
    static defaults(def) {
        return minimatch.defaults(def).Minimatch;
    }
}
minimatch.Minimatch = Minimatch;
minimatch.escape = escape;
minimatch.unescape = unescape;

async function readPullOutput(input) {
  const contents = new Map(
    Object.values(input.allFilesByPattern).flatMap(
      (files) => files.map((file) => [file.path, file.content])
    )
  );
  for (const [path, content] of Object.entries(input.previousContents)) {
    if (content !== null) contents.set(path, content);
  }
  const changedFiles = [];
  for (const [path, content] of Object.entries(input.files)) {
    if (content === null) {
      if (contents.delete(path)) changedFiles.push(path);
    } else {
      if (contents.get(path) !== content) changedFiles.push(path);
      contents.set(path, content);
    }
  }
  const fileAPI = {
    async readFile(path) {
      const content = contents.get(path);
      if (content === void 0)
        throw new Error(`Pull output not found: ${path}`);
      return content;
    },
    async fileExists(path) {
      return contents.has(path);
    },
    async glob(pattern) {
      return [...contents.keys()].filter((path) => minimatch(path, pattern));
    }
  };
  const { mergedKeysByKeyByNamespace } = await gatherLocalKeys({
    allFilesByPattern: await gatherLocalFiles(
      input.translationFilesConfig,
      fileAPI
    ),
    keySeparator: input.keySeparator,
    emptyValueString: input.emptyValueString
  });
  const transformConfigs = input.translationFilesConfig.filter(
    (config) => config.transform
  );
  if (transformConfigs.length > 0) {
    const transformed = await gatherTransformKeys({
      transformConfigs,
      transforms: input.transforms,
      fileAPI,
      emptyValueString: input.emptyValueString
    });
    for (const [namespace, keys] of Object.entries(
      transformed.mergedKeysByKeyByNamespace
    )) {
      mergedKeysByKeyByNamespace[namespace] ?? (mergedKeysByKeyByNamespace[namespace] = {});
      Object.assign(mergedKeysByKeyByNamespace[namespace], keys);
    }
  }
  return { keys: mergedKeysByKeyByNamespace, changedFiles };
}

function createKeySelectionMatcher(keys, namespaces) {
  const compiled = /* @__PURE__ */ new Map();
  const match = (value, pattern) => {
    let matcher = compiled.get(pattern);
    if (!matcher) {
      matcher = new Minimatch(pattern, { nocomment: true, dot: true });
      compiled.set(pattern, matcher);
    }
    return matcher.match(value);
  };
  const matchNamespace = (namespace, pattern) => namespace === "" && (pattern === "*" || pattern === "**") || match(namespace, pattern);
  const keyPatterns = [...new Set(keys)];
  const namespacePatterns = [...new Set(namespaces)];
  return (key) => {
    const namespace = getNamespace$1(key);
    const matchedKeys = keyPatterns.filter((pattern) => {
      if (getComparisonKey(key) === pattern || namespace === "" && key.key === pattern)
        return true;
      const colon = pattern.indexOf(":");
      if (colon !== -1)
        return matchNamespace(namespace, pattern.slice(0, colon)) && match(key.key, pattern.slice(colon + 1));
      return (pattern === "*" || pattern === "**" || namespaces.length > 0 || namespace === "") && match(key.key, pattern);
    });
    const matchedNamespaces = namespacePatterns.filter(
      (pattern) => matchNamespace(namespace, pattern)
    );
    return {
      matchedKeys,
      matchedNamespaces,
      matches: (!keys.length || matchedKeys.length > 0) && (!namespaces.length || matchedNamespaces.length > 0)
    };
  };
}

function isGlob(pattern) {
  return /[*?[\]{}!]/.test(pattern);
}
function resolveSelectedKeys(requestedKeys, mergedKeysByKeyByNamespace, requestedNamespaces = []) {
  const allKeys = Object.values(mergedKeysByKeyByNamespace).flatMap(
    (keys) => Object.values(keys)
  );
  const selected = /* @__PURE__ */ new Set();
  const keyHits = new Map(requestedKeys.map((p) => [p, 0]));
  const namespaceHits = new Map(
    requestedNamespaces.map((p) => [p, 0])
  );
  const match = createKeySelectionMatcher(requestedKeys, requestedNamespaces);
  for (const key of allKeys) {
    const {
      matchedKeys: matchedKeyPatterns,
      matchedNamespaces: matchedNamespacePatterns,
      matches
    } = match(key);
    for (const p of matchedKeyPatterns)
      keyHits.set(p, (keyHits.get(p) ?? 0) + 1);
    for (const p of matchedNamespacePatterns)
      namespaceHits.set(p, (namespaceHits.get(p) ?? 0) + 1);
    if (matches) {
      selected.add(getComparisonKey(key));
    }
  }
  const unmatchedKeys = [...keyHits].filter(([, n]) => n === 0).map(([p]) => p);
  const unmatchedNamespaces = [...namespaceHits].filter(([, n]) => n === 0).map(([p]) => p);
  const problems = [];
  if (unmatchedKeys.length > 0) {
    const hasLiteral = unmatchedKeys.some(
      (p) => !isGlob(p) && !p.includes(":")
    );
    problems.push(
      `No keys match: ${unmatchedKeys.join(", ")}.${hasLiteral ? ` Use the "namespace:key" form to target a key in a namespace.` : ""}`
    );
  }
  if (unmatchedNamespaces.length > 0) {
    problems.push(`No namespaces match: ${unmatchedNamespaces.join(", ")}.`);
  }
  if (problems.length > 0) {
    throw new Error(problems.join(" "));
  }
  if (selected.size === 0 && requestedKeys.length > 0 && requestedNamespaces.length > 0) {
    throw new Error(
      `No keys match --key [${requestedKeys.join(", ")}] within --namespace [${requestedNamespaces.join(", ")}]: the patterns matched individually but their intersection is empty.`
    );
  }
  return selected;
}

async function pullTranslations(input) {
  const { options, mergedKeysByKeyByNamespace } = input;
  let selectedKeys = options.selectedKeys;
  if (!selectedKeys && ((options.keys?.length ?? 0) > 0 || (options.namespaces?.length ?? 0) > 0)) {
    selectedKeys = resolveSelectedKeys(
      options.keys ?? [],
      mergedKeysByKeyByNamespace,
      options.namespaces ?? []
    );
  }
  if (options.onlyExisting) {
    const localKeys = /* @__PURE__ */ new Set();
    for (const keys of Object.values(mergedKeysByKeyByNamespace)) {
      for (const key of Object.values(keys)) {
        if (key.local) localKeys.add(getComparisonKey(key));
      }
    }
    selectedKeys = selectedKeys ? new Set([...selectedKeys].filter((key) => localKeys.has(key))) : localKeys;
  }
  const preparePull = (keepLocalOnly) => prepareFilesToPull({
    mergedKeysInLocalOrder: input.mergedKeysInLocalOrder,
    mergedKeysByKeyByNamespace,
    translationFilesConfig: input.translationFilesConfig,
    allLanguages: input.projectInfo.languages,
    emptyValueString: input.emptyValueString,
    selectedKeys,
    allFilesByPattern: input.allFilesByPattern,
    keepLocalOnly
  });
  let plan = await preparePull(options.keepLocalOnly ?? false);
  if (plan.removedKeys.length > 0 && !await confirmLocalOnlyRemoval(plan.removedKeys, input.prompt)) {
    plan = await preparePull(true);
  }
  const transformed = input.transformConfigs.length > 0 && input.fileAPI ? await pullTransformFiles({
    transformConfigs: input.transformConfigs,
    transforms: input.transforms,
    mergedKeysByKeyByNamespace,
    allLanguages: input.projectInfo.languages,
    selectedKeys,
    fileAPI: input.fileAPI,
    cwd: input.cwd
  }) : { files: {}, previousContents: {} };
  const files = { ...plan.files, ...transformed.files };
  const reportConfigs = [
    ...input.translationFilesConfig.filter(
      (config) => !config.transform && !input.transformConfigs.some(
        (transform) => transform.path === config.path
      )
    ),
    ...input.transformConfigs.map((config) => ({
      ...config,
      transform: config.transform ?? config.path
    }))
  ];
  const output = await readPullOutput({
    files,
    previousContents: transformed.previousContents,
    allFilesByPattern: input.allFilesByPattern,
    translationFilesConfig: reportConfigs,
    transforms: input.transforms,
    keySeparator: input.projectInfo.keySeparator,
    emptyValueString: input.emptyValueString
  });
  const result = computePullResult({
    before: mergedKeysByKeyByNamespace,
    after: output.keys,
    translationFilesConfig: reportConfigs,
    languages: input.projectInfo.languages.map((language) => language.code),
    selectedKeys,
    removedKeys: plan.removedKeys,
    changedFiles: output.changedFiles
  });
  await applyPullPlan(files, input.writeFile, input.removeFile);
  if (plan.removedKeys.length > 0) {
    greenInfo(
      `\u2713 Removed ${plan.removedKeys.length} local key${plan.removedKeys.length !== 1 ? "s" : ""} not on the server`
    );
  }
  return result;
}

async function runCli({
  cliInput,
  allFilesByPattern,
  projectInfo,
  allServerKeys,
  withheldChanges,
  localKeys,
  getFilePatternOrPath,
  writeFile,
  removeFile,
  pushToServer,
  appHost,
  translationFilesConfig,
  prompt,
  exit,
  emptyValueString,
  transformConfigs = [],
  transforms = /* @__PURE__ */ new Map(),
  fileAPI,
  cwd
}) {
  const languagesOnServer = new Set(projectInfo.languages.map((l) => l.code));
  const {
    warnings,
    languagesOnLocal,
    mergedKeysByKeyByNamespace,
    mergedKeysInLocalOrder
  } = localKeys ?? await gatherSyncLocalKeys({
    allFilesByPattern,
    keySeparator: projectInfo.keySeparator,
    emptyValueString,
    transformConfigs,
    transforms,
    fileAPI,
    cwd
  });
  const hasTransforms = transformConfigs.length > 0 && fileAPI;
  let pullResult;
  gatherServerKeys({
    allServerKeys,
    mergedKeysByKeyByNamespace,
    getLangCode: makeGetLangCode(projectInfo.languages),
    getFilePatternOrPath,
    mergedKeysInLocalOrder
  });
  const comparison = compareLocalAndServer(
    languagesOnServer,
    languagesOnLocal,
    mergedKeysByKeyByNamespace,
    emptyValueString
  );
  if (cliInput.action === "push") {
    if (cliInput.keysToRemove && cliInput.keysToRemove.length > 0) {
      comparison.keysToRemove = cliInput.keysToRemove;
    } else if (cliInput.prune) {
      comparison.keysToRemove = Object.values(
        comparison.missingKeysOnLocal
      ).map((key) => ({
        key: key.key,
        namespace: key.server?.namespace ?? ""
      }));
    }
    if (comparison.keysToRemove?.length) comparison.needPush = true;
  }
  const filterKeys = cliInput.action === "push" ? cliInput.keys : cliInput.action === "pull" ? cliInput.options.keys : cliInput.action === "status" ? cliInput.keys : void 0;
  const filterNamespaces = cliInput.action === "push" ? cliInput.namespaces : cliInput.action === "pull" ? cliInput.options.namespaces : cliInput.action === "status" ? cliInput.namespaces : void 0;
  const hasSelectionFilter = (filterKeys?.length ?? 0) > 0 || (filterNamespaces?.length ?? 0) > 0;
  let selectedKeys = cliInput.action === "status" ? cliInput.selectedKeys : cliInput.action === "pull" ? cliInput.options.selectedKeys : void 0;
  let pushFilterSummary;
  let scopedComparison = comparison;
  if (hasSelectionFilter || selectedKeys) {
    selectedKeys ?? (selectedKeys = resolveSelectedKeys(
      filterKeys ?? [],
      mergedKeysByKeyByNamespace,
      filterNamespaces ?? []
    ));
    const keysBefore = Object.keys(comparison.missingOrDifferentKeysOnServer).length + (comparison.keysToRemove?.length ?? 0);
    scopedComparison = filterComparisonBySelectedKeys(comparison, selectedKeys);
    if (cliInput.action === "push") {
      const pushed = Object.keys(scopedComparison.missingOrDifferentKeysOnServer).length + (scopedComparison.keysToRemove?.length ?? 0);
      pushFilterSummary = {
        pushed,
        withheld: withheldChanges ?? keysBefore - pushed,
        patterns: [...filterKeys ?? [], ...filterNamespaces ?? []].join(
          ", "
        )
      };
    }
  }
  if (cliInput.action === "push" && scopedComparison.keysToRemove?.length && !cliInput.allowEmptyPrune && !Object.values(allFilesByPattern).some((files) => files.length > 0) && !hasTransforms) {
    throw new Error(
      "No configured local translation files were found. Refusing to archive server keys. Check your file paths or use --allow-empty-prune to intentionally prune without local files."
    );
  }
  const statusData = computeStatus(
    scopedComparison,
    languagesOnServer,
    languagesOnLocal
  );
  let pushResult;
  if (cliInput.action === "push" && !cliInput.dryRun) {
    pushResult = await push(
      scopedComparison,
      pushToServer,
      projectInfo,
      appHost,
      prompt,
      exit,
      {
        quiet: cliInput.quiet,
        conflictResolution: cliInput.conflictResolution,
        filterSummary: pushFilterSummary
      }
    );
  }
  if (cliInput.action === "pull") {
    pullResult = await pullTranslations({
      options: { ...cliInput.options, selectedKeys },
      mergedKeysInLocalOrder,
      mergedKeysByKeyByNamespace,
      translationFilesConfig,
      projectInfo,
      emptyValueString,
      allFilesByPattern,
      prompt,
      writeFile,
      removeFile,
      transformConfigs,
      transforms,
      fileAPI,
      cwd
    });
  }
  return {
    comparison: scopedComparison,
    warnings,
    status: statusData,
    pushResult,
    pullResult,
    pushFilter: pushFilterSummary,
    mergedKeysByKeyByNamespace
  };
}

function credentialsPath(platform = process.platform) {
  const directory = platform === "win32" ? process.env.APPDATA || join$1(homedir(), "AppData", "Roaming") : process.env.XDG_CONFIG_HOME || join$1(homedir(), ".config");
  return join$1(directory, "babli", "credentials");
}

async function fetchKeyInLoop(host, requestCode) {
  const res = await requestCliJson(
    `${host}/api/cli/getAuthToken?requestCode=${requestCode}`
  );
  if (res.status === "not-found") {
    await new Promise((resolve) => setTimeout(resolve, 2e3));
    return fetchKeyInLoop(host, requestCode);
  } else if (res.status === "ok") {
    return res.key;
  }
  throw new Error("Unexpected status");
}

const legacyPath = path$1.join(import.meta.dirname, "babli_k");
async function writeCredentials(token, migrate = false) {
  const file = credentialsPath();
  await fs$1.mkdir(path$1.dirname(file), { recursive: true, mode: 448 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs$1.writeFile(temporary, token, { mode: 384, flag: "wx" });
    if (process.platform !== "win32") await fs$1.chmod(temporary, 384);
    if (migrate) await fs$1.link(temporary, file);
    else await fs$1.rename(temporary, file);
  } finally {
    await fs$1.rm(temporary, { force: true });
  }
}
function isEnoent(error) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
async function readCredentials(file) {
  try {
    return await fs$1.readFile(file, "utf8");
  } catch (error) {
    if (isEnoent(error)) return void 0;
    throw error;
  }
}
async function removeLegacyCredentials(warnOnFailure) {
  try {
    await fs$1.lstat(legacyPath);
  } catch (error) {
    if (isEnoent(error)) return;
  }
  try {
    await fs$1.rm(legacyPath, { force: true });
  } catch {
    if (warnOnFailure) {
      console.warn(
        `Could not remove legacy credentials at ${legacyPath}. Remove it manually.`
      );
      return;
    }
    throw new CliError(
      "logout_failed",
      `Removed stored credentials, but could not delete legacy token at ${legacyPath}. Remove it manually to complete logout.`
    );
  }
}
async function loadKeyOrTokenFile() {
  if (process.env.BABLI_API_KEY) return process.env.BABLI_API_KEY;
  const stored = await readCredentials(credentialsPath());
  if (stored) return stored;
  if (stored === void 0) {
    const legacy = await readCredentials(legacyPath);
    if (legacy) {
      let migrated = false;
      try {
        await writeCredentials(legacy, true);
        migrated = true;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST")
          return await readCredentials(credentialsPath()) || legacy;
      }
      if (migrated) await removeLegacyCredentials(true);
      return legacy;
    }
  }
  throw new CliError(
    "not_logged_in",
    "You are not logged in. Please run `babli login` for local development. Use `BABLI_API_KEY` in CI."
  );
}
async function logout() {
  await fs$1.rm(credentialsPath(), { force: true });
  await removeLegacyCredentials(false);
}
async function performLogin(host) {
  const requestCode = crypto.randomUUID();
  console.info(
    "Please approve the request in the browser to log in to Babli CLI"
  );
  setTimeout(() => {
    open(`${host}/app/approve-access?request-code=${requestCode}`).catch(
      (err) => {
        console.error("Failed to open browser", err);
      }
    );
    console.info("Waiting for approval...");
  }, 1e3);
  const key = await fetchKeyInLoop(host, requestCode);
  await writeCredentials(key);
  await removeLegacyCredentials(true);
  console.info("Logged in successfully.");
  return key;
}

const CliFileApi = {
  async readFile(path) {
    return fs.readFile(path, "utf-8");
  },
  async fileExists(path) {
    try {
      await fs.access(path);
      return true;
    } catch {
      return false;
    }
  },
  async glob(pattern, options) {
    return glob(pattern, { cwd: options?.cwd, posix: true });
  }
};

async function humanReviewCommand(input) {
  const parsed = await loadConfigFile(CliFileApi);
  if (!parsed) throw configNotFound();
  const accessToken = await loadKeyOrTokenFile();
  const host = parsed.host ?? defaultHost;
  const projectId = parsed.projectId;
  if (input.action === "status") {
    const result2 = await requestCliJson(
      `${host}/api/cli/${projectId}/human-review/status?invitationId=${encodeURIComponent(input.invitationId)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    console.info(JSON.stringify(result2, null, 2));
    return 0;
  }
  const translationIds = await resolveTranslationIds(
    host,
    projectId,
    accessToken,
    input.options
  );
  const requestId = input.options.requestId ?? randomUUID();
  const result = await requestCliJson(
    `${host}/api/cli/${projectId}/human-review/request`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        requestId,
        reason: input.options.reason,
        translationIds,
        sourceLanguageCode: input.options.source
      })
    }
  );
  if (input.options.json) console.info(JSON.stringify(result, null, 2));
  else {
    const receipt = result;
    console.info(`Review link: ${receipt.url ?? ""}`);
    console.info(
      `Subscribers: ${receipt.subscriber_count ?? 0}. Emails queued: ${receipt.notified_count ?? 0}. Languages: ${(receipt.languages ?? []).join(", ")}`
    );
    console.info(`Request ID: ${requestId}`);
  }
  return 0;
}
async function resolveTranslationIds(host, projectId, accessToken, options) {
  if (options.translationId.length) return options.translationId;
  if (!options.key.length) {
    throw new Error(
      "Pass --translation-id or --key for the wording to review."
    );
  }
  const { keys } = await listCliKeys(host, projectId, accessToken, {
    includeArchived: false
  });
  const wanted = new Set(options.key);
  const languages = new Set(options.language);
  const ids = keys.flatMap((key) => {
    const names = [
      key.key,
      key.namespace ? `${key.namespace}:${key.key}` : key.key
    ];
    if (!names.some((name) => wanted.has(name))) return [];
    return key.translations.flatMap((translation) => {
      const code = translation.language?.code;
      if (languages.size && (!code || !languages.has(code))) return [];
      return [translation.id];
    });
  });
  if (!ids.length) {
    throw new Error(
      "No matching translations. Check the key name and language code."
    );
  }
  return ids;
}

async function readMetadataUpdate(options, flags) {
  if (options.descriptionFile === "-" && options.instructionsFile === "-") {
    throw new Error("Only one field can read from stdin.");
  }
  const fields = {
    name: options.name,
    description: options.description,
    instructions: options.instructions
  };
  for (const field of ["description", "instructions"]) {
    fields[field] = await readMutuallyExclusiveValue({
      direct: options[field],
      directName: `--${field}`,
      file: options[`${field}File`],
      fileName: `--${field}-file`,
      flags
    });
  }
  if (fields.name !== void 0 && !fields.name.trim())
    throw new Error("Name cannot be blank.");
  if (Object.values(fields).every((value) => value === void 0))
    throw new Error("Provide at least one field to update.");
  return fields;
}

async function organizationCommand(ctx, input) {
  if (input.action === "list") {
    const organizations = await listCliOrganizations(ctx.host, ctx.accessToken);
    if (ctx.flags.json)
      printJson({
        version: 1,
        command: "organization_list",
        status: "ok",
        organizations
      });
    else
      for (const org of organizations)
        console.info(`${org.id} ${org.name} (${org.role})`);
    return;
  }
  const id = input.options.organization;
  if (!id) throw new Error("Provide --organization.");
  const body = input.action === "update" ? await readMetadataUpdate(input.options, ctx.flags) : void 0;
  const result = await administrationRequest(
    ctx,
    `organizations/${encodeURIComponent(id)}`,
    input.action === "get" ? "GET" : "PATCH",
    body
  );
  if (ctx.flags.json)
    printJson({
      version: 1,
      command: `organization_${input.action}`,
      status: input.action === "get" ? "ok" : "updated",
      ...result
    });
  else
    console.info(
      `${result.organization.name}
id: ${result.organization.id}
instructions: ${result.organization.instructions}`
    );
}

async function projectMetadataCommand(ctx, action, options) {
  const projectId = options.project ?? ctx.projectId;
  if (!projectId)
    throw new Error(
      "Provide --project or run from a directory with babli.json."
    );
  const path = `${encodeURIComponent(projectId)}/project${options.includeInherited ? "?includeInherited=true" : ""}`;
  const body = action === "update" ? await readMetadataUpdate(options, ctx.flags) : void 0;
  const result = await administrationRequest(ctx, path, action === "get" ? "GET" : "PATCH", body);
  if (ctx.flags.json) {
    printJson({
      version: 1,
      command: `project_${action}`,
      status: action === "get" ? "ok" : "updated",
      project: result.project
    });
    return;
  }
  const project = result.project;
  console.info(
    `${project.name}
id: ${project.id}
description: ${project.description}
instructions: ${project.instructions}`
  );
  if (project.organization) {
    console.info(
      `company: ${project.organization.name} (${project.organization.id})
company instructions: ${project.organization.instructions}
Project instructions take precedence where they conflict.`
    );
  }
}

async function inspectQualityRun(context, runId, wait, timeout) {
  const id = stringType().uuid().parse(runId);
  const deadline = Date.now() + numberType().int().min(1).parse(timeout) * 1e3;
  while (true) {
    const raw = await requestCliJson(
      `${context.host}/api/cli/${context.projectId}/quality/runs/${id}`,
      { headers: { Authorization: `Bearer ${context.accessToken}` } }
    );
    const result = objectType({
      status: enumType(["running", "awaiting_output", "complete", "failed"])
    }).passthrough().parse(raw);
    if (!wait || result.status !== "running") return result;
    if (Date.now() >= deadline) return { ...result, status: "timeout" };
    await setTimeout$1(1e3);
  }
}

function parseCreditUnits(value) {
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) {
    throw new Error(
      `Invalid credit limit: "${value}". Use a non-negative amount with at most two decimals.`
    );
  }
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const units = whole * 100 + fraction;
  if (!Number.isSafeInteger(units)) {
    throw new Error(`Credit limit is too large: "${value}".`);
  }
  return units;
}

async function qualityCommand(context, input) {
  const timeout = input.action === "decide" ? 300 : coerce.number().int().min(1).max(3600).parse(input.options.timeout);
  const url = `${context.host}/api/cli/${context.projectId}/quality`;
  const post = (path, body) => requestCliJson(`${url}/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${context.accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  let result;
  if (input.action === "decide") {
    const body = objectType({ decisions: arrayType(reviewDecisionInput).min(1).max(100) }).strict().parse(JSON.parse(await readFile(input.file, "utf8")));
    result = objectType({
      results: arrayType(
        objectType({ status: enumType(["saved", "error"]) }).passthrough()
      )
    }).passthrough().parse(await post("decisions", body));
  } else if (input.action === "show" || input.action === "retry") {
    if (input.action === "retry")
      await post(`runs/${stringType().uuid().parse(input.runId)}/retry`, {});
    result = await inspectQualityRun(
      context,
      input.runId,
      input.options.wait ?? false,
      timeout
    );
  } else {
    const options = input.options;
    const selection = reviewSelection.parse({
      ...options.sources ? { scope: "source_wording" } : {},
      jobId: options.job,
      keys: options.key,
      namespaces: options.namespace,
      keyIds: options.keyId.length ? options.keyId : void 0,
      translationIds: options.translationId.length ? options.translationId : void 0,
      languages: options.languages?.split(",").map((code) => code.trim()),
      source: options.source,
      model: options.model,
      recheck: options.recheck
    });
    if (options.estimate)
      result = recordType(unknownType()).parse(await post("estimate", selection));
    else {
      if (options.maxCredits === void 0)
        throw new Error(
          "Review submission requires --max-credits. Use --estimate first; a current AI pass grants AI approval without applying corrections."
        );
      const requestId = stringType().uuid().parse(options.requestId ?? randomUUID());
      process.stderr.write(
        `Review request ID: ${requestId}. Reuse --request-id with identical arguments if submission is interrupted.
`
      );
      const receipt = objectType({
        runId: stringType().uuid(),
        requestId: stringType().uuid(),
        creditUnits: numberType()
      }).parse(
        await post("runs", {
          ...selection,
          requestId,
          maxCreditUnits: parseCreditUnits(options.maxCredits)
        })
      );
      result = options.wait ? await inspectQualityRun(context, receipt.runId, true, timeout) : {
        version: 1,
        command: "quality",
        status: "started",
        run_id: receipt.runId,
        request_id: receipt.requestId,
        credit_units: receipt.creditUnits,
        next_actions: [
          {
            command: [
              "babli",
              "quality",
              "show",
              receipt.runId,
              "--wait",
              "--json"
            ],
            paid: false
          }
        ]
      };
    }
  }
  console.info(JSON.stringify(result, null, 2));
  const decisions = arrayType(objectType({ status: stringType() })).safeParse(result.results);
  return result.status === "failed" || result.status === "timeout" || decisions.success && decisions.data.some((item) => item.status === "error") ? 2 : 0;
}

function registerAdministrationCommands(program, run, withGlobalOptions) {
  const organization = program.command("organization").description(
    "Manage organization metadata and shared translation instructions"
  );
  for (const action of ["list", "get", "update"]) {
    const command = withGlobalOptions(organization.command(action));
    if (action !== "list")
      command.requiredOption("--organization <id>", "Organization id");
    if (action === "update")
      command.option("--name <name>", "Organization name").option("--instructions <text>", "Shared translation instructions").option(
        "--instructions-file <path>",
        "Read shared instructions from a file or - for stdin"
      );
    command.action(
      async (options) => run({ kind: "organization", action, options })
    );
  }
  const glossary = program.command("glossary").description(
    "Manage project and organization glossary terms; project scope defaults to babli.json"
  );
  const collect = (value, values = []) => [...values, value];
  const withScope = (command) => withGlobalOptions(command).option("--project <id>", "Project id (defaults to babli.json)").option(
    "--organization <id>",
    "Organization scope; cannot be combined with --project"
  );
  withScope(glossary.command("list")).description("List glossary terms owned by the selected scope").option(
    "--include-inherited",
    "Also show organization terms, labeled by scope"
  ).action(
    async (options) => run({ kind: "glossary", action: "list", options })
  );
  for (const action of ["get", "remove", "move-to-organization"]) {
    withScope(glossary.command(action)).argument("<term-id>").description(
      action === "move-to-organization" ? "Move a project term to its organization; fails on conflicts" : `${action === "get" ? "Read" : "Delete"} a term owned by the selected scope`
    ).action(
      async (id, options) => run({ kind: "glossary", action, id, options })
    );
  }
  for (const action of ["upsert", "update"]) {
    const command = withScope(glossary.command(action)).description(
      action === "upsert" ? "Create or merge a term by term text and source language" : "Patch a term by id; preserves omitted translations"
    );
    if (action === "update")
      command.argument("<term-id>").option("--term <text>", "New term text").option("--source-language <code>", "New source language");
    else
      command.requiredOption("--term <text>", "Term text").requiredOption("--source-language <code>", "Source language code");
    command.option(
      "--description <text>",
      "Note for translator; empty string clears it"
    ).option(
      "--translation <code=value>",
      "Set a target translation (repeatable)",
      collect
    );
    if (action === "update") {
      command.option(
        "--remove-translation <code>",
        "Remove a target translation (repeatable)",
        collect
      ).action(
        async (id, options) => run({ kind: "glossary", action, id, options })
      );
    } else
      command.action(
        async (options) => run({ kind: "glossary", action, options })
      );
  }
  withScope(glossary.command("export")).description("Export owned terms as portable versioned JSON").requiredOption("--output <path>", "Destination JSON file").action(
    async (options) => run({ kind: "glossary", action: "export", options })
  );
  withScope(glossary.command("import")).description(
    "Atomically merge JSON terms; preserves unrelated terms and translations"
  ).requiredOption("--file <path>", "JSON file or - for stdin").option("--dry-run", "Validate permissions and file without writing").action(
    async (options) => run({ kind: "glossary", action: "import", options })
  );
}

function withProvenanceOptions(command) {
  return command.option("--tool <name>", "Default worker tool name (cli_reported)").option("--tool-version <version>", "Default worker tool version").option("--provider <name>", "Default worker model provider").option("--model <id>", "Default worker model identifier").option("--model-alias <alias>", "Default worker model alias").option("--reasoning-effort <level>", "Default worker reasoning effort").option("--thinking-mode <mode>", "Default worker thinking mode").option("--thinking-budget <tokens>", "Default worker thinking budget");
}
function registerAgentCommands(program, run, withGlobalOptions) {
  const agent = program.command("agent").description(
    "Translate and review using your own agent; current review passes grant AI approval"
  );
  withProvenanceOptions(withGlobalOptions(agent.command("prepare <operation>"))).requiredOption("--output <directory>").option("--source <code>").option("--languages <codes>").option(
    "--key-id <uuid>",
    "Select keys (repeatable)",
    (value, values) => [...values, value],
    []
  ).option(
    "--replace-existing",
    "Explicitly replace selected existing translations",
    false
  ).option(
    "--allow-unapproved-sources",
    "Translate using sources without current approval"
  ).option(
    "--include-approved",
    "Review items that already have current approval"
  ).option("--batch-size <n>", "Maximum items per batch (1\u2013200, default 60)").option("--source-wording", "Review source wording itself", false).option(
    "--recheck <result-id>",
    "Prepare an external review recheck for a prior review result"
  ).option("--request-id <uuid>", "Reuse after interrupted preparation").action(
    async (operation, options) => run({ action: "prepare", operation, options })
  );
  withProvenanceOptions(withGlobalOptions(agent.command("download <run-id>"))).requiredOption("--output <directory>").action(
    async (runId, options) => run({ action: "download", runId, output: options.output, options })
  );
  for (const action of ["validate", "import"]) {
    withProvenanceOptions(
      withGlobalOptions(agent.command(`${action} <directory>`))
    ).option(
      "--metadata <path>",
      "JSON file with default and per-batch worker provenance metadata"
    ).action(
      async (directory, options) => run({ action, directory, options })
    );
  }
  withGlobalOptions(agent.command("status <directory>")).action(
    async (directory) => run({ action: "status", directory })
  );
}

function registerQualityCommands(program, run, withGlobalOptions) {
  const quality = program.command("quality").description(
    "Review existing translations and record agent decisions; a current AI pass approves wording"
  );
  const collect = (value, values) => [...values, value];
  withGlobalOptions(quality.command("check")).description(
    "Estimate or submit one-model review; never generates missing text"
  ).option(
    "--job <id>",
    "Review the exact key/language pairs from a translation job"
  ).option("--key <pattern>", "Namespaced key glob (repeatable)", collect, []).option("--namespace <pattern>", "Namespace glob (repeatable)", collect, []).option("--key-id <id>", "Key UUID (repeatable)", collect, []).option(
    "--translation-id <id>",
    "Exact translation UUID (repeatable)",
    collect,
    []
  ).option("--languages <codes>", "Target language codes (comma-separated)").option("--source <code>", "Declared source language").option(
    "--sources",
    "Review source wording selected by exact --translation-id values"
  ).addOption(
    new Option("--model <model>", "Reviewer; 1 credit per batch").choices([defaultReviewModel]).default(defaultReviewModel)
  ).option(
    "--recheck <result-id>",
    "Recheck one result with current inputs and saved clarifications"
  ).option("--estimate", "Inspect scope and price without spending").option(
    "--request-id <uuid>",
    "Reuse the original request ID after an uncertain submission"
  ).option(
    "--max-credits <amount>",
    "Maximum authorized charge; required to submit"
  ).option("--wait", "Wait for review completion").option("--timeout <seconds>", "Maximum wait time", "300").action(
    async (options) => run({ action: "check", options })
  );
  for (const action of ["show", "retry"])
    withGlobalOptions(quality.command(action)).argument("<run-id>").description(
      action === "show" ? "Inspect reports, coverage, decisions and freshness" : "Retry failed execution once without another customer charge"
    ).option("--wait", "Wait for completion").option("--timeout <seconds>", "Maximum wait time", "300").action(
      async (runId, options) => run({ action, runId, options })
    );
  withGlobalOptions(quality.command("decide")).description(
    "Record apply/dismiss/clarify/defer actions; never starts a paid recheck"
  ).requiredOption(
    "--file <path>",
    "JSON file containing decisions with request IDs and expected revisions"
  ).action(
    async (options) => run({ action: "decide", file: options.file })
  );
}

function renderPullJson(result, { full = false } = {}) {
  const translations = result.addedTranslations.length + result.updatedTranslations.length;
  const changed = translations + result.removedTranslations.length + result.removedKeys.length + result.changedFiles.length;
  const countsByLanguage = /* @__PURE__ */ new Map();
  for (const { language } of result.remainingMissingTranslations)
    countsByLanguage.set(language, (countsByLanguage.get(language) ?? 0) + 1);
  return JSON.stringify(
    {
      version: 2,
      command: "pull",
      status: changed > 0 ? "pulled" : "nothing_to_pull",
      summary: {
        added_translations: result.addedTranslations,
        updated_translations: result.updatedTranslations,
        removed_translations: result.removedTranslations,
        remaining_missing_by_language: Object.fromEntries(
          [...countsByLanguage].sort(([a], [b]) => a.localeCompare(b))
        ),
        ...full ? {
          remaining_missing_translations: result.remainingMissingTranslations
        } : result.remainingMissingTranslations.length ? { remaining_missing_translations_truncated: true } : {}
      },
      removed_keys: result.removedKeys.map((key) => ({
        key: key.key,
        namespace: key.namespace,
        files: key.paths
      })),
      changed_files: result.changedFiles,
      counts: {
        added_translations: result.addedTranslations.length,
        updated_translations: result.updatedTranslations.length,
        removed_translations: result.removedTranslations.length,
        remaining_missing_translations: result.remainingMissingTranslations.length,
        translations,
        removed_keys: result.removedKeys.length,
        changed_files: result.changedFiles.length
      }
    },
    null,
    2
  );
}

function summarize(work, strategy) {
  const languages = /* @__PURE__ */ new Set();
  let languagePairs = 0;
  for (const item of work) {
    languagePairs += item.languages.length;
    for (const lang of item.languages) languages.add(lang);
  }
  return {
    keys: work.length,
    language_pairs: languagePairs,
    languages: [...languages].sort(),
    strategy
  };
}
function serializeWorkItems(work) {
  return work.map((item) => ({
    key_id: item.keyId,
    key: item.key,
    namespace: item.namespace,
    missing_languages: item.languages
  }));
}

function printTranslationEstimate({
  flags,
  work,
  summary,
  estimate,
  blocked
}) {
  const credits = {
    total: estimate.creditsToUse.total,
    monthly: estimate.creditsToUse.monthly,
    persistent: estimate.creditsToUse.persistent,
    has_enough: estimate.creditsToUse.hasEnough,
    need_to_buy: estimate.creditsToUse.needToBuy,
    unit_scale: 100,
    display_total: estimate.creditsToUse.total / 100,
    display_monthly: estimate.creditsToUse.monthly / 100,
    display_persistent: estimate.creditsToUse.persistent / 100,
    display_need_to_buy: estimate.creditsToUse.needToBuy / 100
  };
  if (flags.json) {
    console.info(
      JSON.stringify(
        {
          version: 1,
          command: "translate",
          status: work.length ? "estimate" : blocked.length ? "blocked" : "skipped",
          ...blocked.length ? { blocked } : {},
          summary,
          work_items: serializeWorkItems(work),
          process_counts: {
            total: estimate.numberOfProcesses,
            finished: 0,
            failed: 0
          },
          billing: estimate.numberOfBillableProcesses === void 0 ? void 0 : { billable_processes: estimate.numberOfBillableProcesses },
          credits
        },
        null,
        2
      )
    );
  } else {
    console.info(
      `
${Bold}Estimate: ${summary.keys} key(s), ${summary.language_pairs} language pair(s).${Reset}`
    );
    console.info(
      `${Dim}Credits needed: ${credits.display_total} (monthly ${credits.display_monthly}, persistent ${credits.display_persistent})${Reset}`
    );
    if (credits.has_enough) {
      console.info(`${FgGreen}You have enough credits.${Reset}`);
    } else {
      console.info(
        `${FgYellow}Not enough credits \u2014 need to buy ${credits.display_need_to_buy} more.${Reset}`
      );
    }
  }
  if (!flags.json && blocked.length)
    console.info(
      `Blocked keys: ${blocked.map((key) => `${key.keyId}: ${key.reason === "missing_approval" ? "source approval required" : key.reason}`).join(", ")}`
    );
  return 0;
}

function formatZodError(error) {
  const details = error.issues.map(({ path, message, code }) => ({
    path: path.join("."),
    message,
    code
  }));
  return {
    code: "invalid_input",
    message: details.map(({ path, message }) => `${path || "(root)"}: ${message}`).join("; "),
    details
  };
}

function serializeCliError(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ZodError) return formatZodError(error);
  if (error instanceof CliError) {
    return {
      message,
      code: error.code,
      ...error.details === void 0 ? {} : { details: error.details },
      ...error.hint === void 0 ? {} : { hint: error.hint }
    };
  }
  if (!(error instanceof CliRequestError)) return { message };
  const details = error.details;
  const hint = details && typeof details === "object" && "hint" in details ? details.hint : void 0;
  return {
    message,
    ...error.code ? { code: error.code } : {},
    ...error.httpStatus !== void 0 ? { http_status: error.httpStatus } : {},
    ...details !== void 0 ? { details } : {},
    ...typeof hint === "string" ? { hint } : {}
  };
}

async function scopedEstimateCommand(context, input) {
  try {
    const result = await requestCliJson(
      `${context.host}/api/cli/${context.projectId}/estimateSelection`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${context.accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(input)
      }
    );
    return printTranslationEstimate({
      flags: context.flags,
      work: result.work,
      summary: summarize(result.work, input.strategy),
      estimate: result,
      blocked: result.blocked
    });
  } catch (error) {
    if (context.flags.json)
      console.info(
        JSON.stringify({
          version: 1,
          command: "translate",
          status: "failed",
          error: serializeCliError(error)
        })
      );
    else
      console.error(
        `${FgRed}Translation failed: ${serializeCliError(error).message}${Reset}`
      );
    return 2;
  }
}

function validateSourceApprovalOptions(options) {
  if (options.allowUnapprovedSources && (options.reviewSources || options.sourceReviewRun || options.sourceReviewRequestId)) {
    throw new Error(
      "Choose --review-sources or --allow-unapproved-sources, not both."
    );
  }
  if (options.sourceReviewRequestId && !options.reviewSources) {
    throw new Error("--source-review-request-id requires --review-sources.");
  }
  if (options.sourceReviewRun && options.sourceReviewRequestId) {
    throw new Error(
      "Resume with --source-review-run without a new request ID."
    );
  }
  for (const id of [options.sourceReviewRequestId, options.sourceReviewRun]) {
    if (id !== void 0) stringType().uuid().parse(id);
  }
}

function typescriptGrammarPath() {
  const bundled = new URL("./tree-sitter-tsx.wasm", import.meta.url);
  if (existsSync(bundled)) return fileURLToPath(bundled);
  return fileURLToPath(
    new URL("../../web/public/parsers/tree-sitter-tsx.wasm", import.meta.url)
  );
}

function warnSkippedArrays(warnings) {
  if (!warnings.length) return;
  const total = warnings.reduce(
    (sum, warning) => sum + warning.skippedStrings,
    0
  );
  console.warn(
    `Warning: Skipped ${total} string(s) inside unsupported arrays. Use keyed objects to sync these strings.`
  );
  for (const { file, keyPath, skippedStrings } of warnings)
    console.warn(`  ${file} \u2014 ${keyPath} (${skippedStrings} strings)`);
}

const nodeParts = process.versions.node.split(".").map(Number);
const major = nodeParts[0] ?? 0;
const minor = nodeParts[1] ?? 0;
if (major < 20 || major === 20 && minor < 11) {
  console.error(
    "\x1B[31mError: Babli CLI requires Node.js version 20.11 or higher\x1B[0m"
  );
  console.error(`Current version: ${process.versions.node}`);
  process.exit(1);
}

function summarizeSyncStatus(status) {
  const translations = Object.values(status.toPull.missingTranslations);
  return {
    newKeys: status.toPush.newKeys.length,
    changedValues: status.toPush.changedValues.length,
    newLanguages: status.languages.localOnly.length,
    pushLanguages: Object.keys(status.toPush.missingTranslations).length,
    pullKeys: status.toPull.missingKeys.length,
    pullTranslations: translations.reduce((sum, keys) => sum + keys.length, 0),
    pullLanguages: Object.keys(status.toPull.missingTranslations).length,
    pullDistinctKeys: new Set(translations.flat()).size,
    serverOnlyKeys: status.issues.serverOnlyKeys.length,
    needPush: status.needPush,
    needPull: status.needPull
  };
}

const jobHistoryPage = objectType({
  limit: coerce.number().int().min(1).max(100).default(20),
  offset: coerce.number().int().min(0).max(2147483647).default(0)
});

const agentTranslationGuidance = `Agents must prepare descriptions before translation.
1. Push new keys and source changes first: babli push --json --no-interaction.
2. Export current context: babli key export --language <source-code> --output keys.json.
3. Inspect code usages for the keys you will translate. Keep useful descriptions;
   draft missing or outdated descriptions with meaning and placeholder context.
4. Check and save drafts: babli key update --file descriptions.json --dry-run,
   then babli key update --file descriptions.json. Resolve conflicts first.
5. Estimate, translate, and pull only keys with prepared descriptions.
6. If sources need approval, sync with --review-sources (recommended) and a
   --max-credits cap for review plus translation, or explicitly choose
   --allow-unapproved-sources. Inspect blocked keys and review findings;
   a skipped translation phase does not mean all translations are present.
Record unclear keys as unresolved; leave them out of translation until clarified.
Use sync-and-translate only after descriptions cover its selected keys and source changes.`;

function count$1(amount, noun) {
  return amount > 0 ? `${amount} ${noun}${amount === 1 ? "" : "s"}` : null;
}
function assertNoUnpushedChanges(status) {
  if (!status.needPush) return;
  const missingTranslations = Object.values(
    status.toPush.missingTranslations
  ).reduce((sum, keys) => sum + keys.length, 0);
  const parts = [
    count$1(status.toPush.newKeys.length, "new key"),
    count$1(status.toPush.changedValues.length, "changed translation"),
    count$1(missingTranslations, "missing translation"),
    count$1(status.languages.localOnly.length, "local-only language")
  ].filter((part) => part !== null);
  const summary = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  throw new CliRequestError({
    code: "unpushed_changes",
    message: `Local files have changes that are not pushed${summary}. Run "babli push" first so the pull after renaming does not discard them, or pass --allow-unpushed.`
  });
}

function plural(n, word) {
  return `${n} ${word}${n !== 1 ? "s" : ""}`;
}
function buildPushDetail(status) {
  const newKeys = status.newKeys;
  const changed = status.changedValues;
  const newLangs = status.newLanguages;
  const translationLangs = status.pushLanguages;
  const parts = [];
  const keyPart = newKeys > 0 && changed > 0 ? `${plural(newKeys + changed, "key")} (${newKeys} new)` : newKeys > 0 ? `${plural(newKeys, "new key")}` : `${plural(changed, "changed value")}`;
  parts.push(keyPart);
  if (newLangs > 0) {
    parts.push(`${plural(newLangs, "new language")}`);
  } else if (translationLangs > 1) {
    parts.push(`${plural(translationLangs, "language")}`);
  }
  return parts.join(" \xB7 ");
}
function buildPullDetail(status) {
  const newKeys = status.pullKeys;
  const translationCount = status.pullTranslations;
  const langCount = status.pullLanguages;
  const distinctKeys = status.pullDistinctKeys;
  const totalKeys = distinctKeys + newKeys;
  const parts = [];
  if (totalKeys > 0) {
    const keyStr = newKeys > 0 ? `${plural(totalKeys, "key")} (${newKeys} new)` : `${plural(totalKeys, "key")}`;
    parts.push(keyStr);
  }
  if (translationCount > 0) {
    parts.push(`${plural(translationCount, "translation")}`);
  }
  if (langCount > 0) {
    parts.push(`${plural(langCount, "language")}`);
  }
  return parts.join(" \xB7 ");
}
function computeDashboard(status, questionsCount, projectName, options) {
  const pushCount = status.newKeys + status.changedValues;
  const pullCount = status.pullKeys + status.pullTranslations;
  const badges = [];
  if (pushCount > 0) {
    badges.push({
      icon: "\u2B06",
      count: pushCount,
      label: "to push",
      detail: buildPushDetail(status)
    });
  }
  if (pullCount > 0) {
    badges.push({
      icon: "\u2B07",
      count: pullCount,
      label: "to pull",
      detail: buildPullDetail(status)
    });
  }
  if (questionsCount > 0) {
    badges.push({
      icon: "\u2753",
      count: questionsCount,
      label: "questions",
      detail: `${plural(questionsCount, "question")}`
    });
  }
  const isInSync = badges.length === 0;
  const menuItems = [];
  if (!isInSync) {
    if (status.needPush || status.serverOnlyKeys > 0) {
      menuItems.push({
        value: "sync-and-translate",
        label: status.serverOnlyKeys > 0 ? `Sync & Translate  (review ${plural(status.serverOnlyKeys, "server-only key")}, push, translate, pull)` : `Sync & Translate  (push ${pushCount} new, translate, pull results)`
      });
    }
    if (status.needPush) {
      menuItems.push({ value: "push", label: "Push" });
    }
    if (status.needPull) {
      menuItems.push({ value: "pull", label: "Pull" });
    }
    if (questionsCount > 0) {
      menuItems.push({ value: "questions", label: "Answer questions" });
    }
    menuItems.push({ value: "details", label: "View details" });
    menuItems.push({ value: "exit", label: "Exit" });
  }
  const warnings = [];
  if (options?.questionsFetchFailed) {
    warnings.push("Failed to fetch questions");
  }
  return { projectName, badges, menuItems, isInSync, warnings };
}

function badgeColor(icon) {
  if (icon === "\u2B06") return FgGreen;
  if (icon === "\u2B07") return FgBlue;
  return FgYellow;
}
function renderDashboardHuman(model) {
  const lines = [];
  lines.push("");
  lines.push(`${Bold}babli${Reset}  ${model.projectName}`);
  lines.push("");
  if (model.isInSync && model.warnings.length === 0) {
    lines.push(`  ${FgGreen}Everything is in sync.${Reset}`);
    lines.push("");
    return lines.join("\n");
  }
  for (const badge of model.badges) {
    if (badge.detail) {
      lines.push(`  ${badgeColor(badge.icon)}${badge.icon} ${badge.detail}${Reset}`);
    }
  }
  for (const warning of model.warnings) {
    lines.push(`  ${FgYellow}\u26A0 ${warning}${Reset}`);
  }
  lines.push("");
  return lines.join("\n");
}
function renderDashboardJson(model, status, questionsCount) {
  const toPush = {
    new_keys: status.newKeys,
    changed_values: status.changedValues
  };
  const toPull = {
    translations: status.pullTranslations,
    server_only_keys: status.serverOnlyKeys
  };
  const infoLines = [];
  const pushTotal = toPush.new_keys + toPush.changed_values;
  const pullTotal = toPull.translations + toPull.server_only_keys;
  if (pushTotal > 0 && pullTotal > 0) {
    infoLines.push(
      `${pushTotal} local changes to push, ${pullTotal} translations available to pull.`
    );
  } else if (pushTotal > 0) {
    infoLines.push(`${pushTotal} local changes to push.`);
  } else if (pullTotal > 0) {
    infoLines.push(`${pullTotal} translations available to pull.`);
  } else {
    infoLines.push("Everything is in sync.");
  }
  if (!model.isInSync) {
    infoLines.push("");
    infoLines.push("Suggested next steps:");
    if (status.needPush) {
      infoLines.push(
        "- `babli sync-and-translate --json` \u2014 push your changes, translate, pull results"
      );
    }
    if (status.needPull) {
      infoLines.push(
        "- `babli pull --json` \u2014 pull all available translations"
      );
    }
    infoLines.push(
      "- `babli status --json --full` \u2014 see detailed breakdown"
    );
  }
  return JSON.stringify(
    {
      version: 1,
      status: model.isInSync ? "clean" : "has_changes",
      summary: { to_push: toPush, to_pull: toPull, questions: questionsCount },
      warnings: model.warnings,
      info: infoLines.join("\n"),
      conflicts: []
    },
    null,
    2
  );
}

async function chooseWorkflowAction(input) {
  let questionsFetchFailed = false;
  const [summary, questions] = await Promise.all([
    input.loadSummary(),
    input.loadQuestions().catch(() => {
      questionsFetchFailed = true;
      return [];
    })
  ]);
  const dashboard = computeDashboard(
    summary,
    questions.length,
    input.projectName,
    { questionsFetchFailed }
  );
  if (input.flags.json) {
    console.info(renderDashboardJson(dashboard, summary, questions.length));
    return {
      choice: "exit",
      needPush: summary.needPush,
      needPull: summary.needPull
    };
  }
  console.info(renderDashboardHuman(dashboard));
  const choice = dashboard.isInSync ? "exit" : await select({
    message: "What would you like to do?",
    choices: dashboard.menuItems.map((item) => ({
      value: item.value,
      name: item.label
    }))
  });
  return { choice, needPush: false, needPull: false };
}

function computeTranslationPlan(params) {
  const selected = params.selectedKeys ?? ((params.keys?.length ?? 0) + (params.namespaces?.length ?? 0) > 0 ? resolveSelectedKeys(
    params.keys ?? [],
    params.mergedKeysByKeyByNamespace,
    params.namespaces ?? []
  ) : void 0);
  const work = [];
  const blocked = [];
  for (const namespace of Object.values(params.mergedKeysByKeyByNamespace)) {
    for (const key of Object.values(namespace)) {
      if (!key.server || params.onlyExisting && !key.local || selected && !selected.has(getComparisonKey(key)))
        continue;
      const languages = params.targetLanguages.filter((language) => {
        if (params.languages && !params.languages.includes(language))
          return false;
        const translation = key.translations[language]?.server;
        const missing = translation?.currentValue == null || params.emptyValueString === "" && translation.currentValue === "";
        return missing || params.strategy === "replace" || params.strategy === "not-approved" && !summarizeCliQuality(translation?.quality).approved;
      });
      if (!languages.length) continue;
      const item = {
        keyId: key.server.id,
        key: key.key,
        namespace: key.server.namespace,
        languages
      };
      const sources = Object.entries(key.translations).flatMap(
        ([language, translation]) => !params.targetLanguages.includes(language) && (!params.primaryLanguage || params.primaryLanguage === language) && translation.server?.currentValue?.trim() ? [
          {
            translationId: translation.server.id,
            language,
            quality: summarizeCliQuality(translation.server.quality)
          }
        ] : []
      );
      const usable = sources.filter((source) => !source.quality.blocked);
      if (usable.some(
        (source) => params.allowUnapprovedSources || source.quality.approved
      )) {
        work.push(item);
        continue;
      }
      blocked.push({
        ...item,
        reason: !sources.length ? "missing_source" : !usable.length ? "unresolved_concern" : usable.length > 1 ? "primary_source_required" : "missing_approval",
        sources: (usable.length ? usable : sources).map(
          ({ translationId, language }) => ({ translationId, language })
        )
      });
    }
  }
  return { work, blocked };
}

function computeTranslationWork(params) {
  return computeTranslationPlan(params).work;
}

function computeTranslationCoverage(input) {
  const selected = (input.keys?.length ?? 0) > 0 || (input.namespaces?.length ?? 0) > 0 ? resolveSelectedKeys(
    input.keys ?? [],
    input.syncResult.mergedKeysByKeyByNamespace,
    input.namespaces ?? []
  ) : void 0;
  const workItems = computeTranslationWork({
    mergedKeysByKeyByNamespace: input.syncResult.mergedKeysByKeyByNamespace,
    targetLanguages: input.targetLanguages,
    strategy: "missing",
    onlyExisting: false,
    emptyValueString: input.emptyValueString,
    keys: input.keys,
    namespaces: input.namespaces
  });
  const workIds = new Set(workItems.map((item) => item.keyId));
  const blockedItems = [];
  let keysWithMissingTranslations = 0;
  let missingLanguagePairs = 0;
  for (const keysInNamespace of Object.values(
    input.syncResult.mergedKeysByKeyByNamespace
  )) {
    for (const key of Object.values(keysInNamespace)) {
      const keyId = key.server?.id;
      if (!keyId || selected && !selected.has(getComparisonKey(key)))
        continue;
      const missingLanguages = input.targetLanguages.filter((language) => {
        const value = key.translations[language]?.server?.currentValue;
        return value == null || input.emptyValueString === "" && value === "";
      });
      if (missingLanguages.length === 0) continue;
      keysWithMissingTranslations += 1;
      missingLanguagePairs += missingLanguages.length;
      if (!workIds.has(keyId)) {
        blockedItems.push({
          keyId,
          key: key.key,
          namespace: key.server?.namespace ?? key.local?.namespace ?? "",
          missingLanguages,
          reason: "no_approved_reference"
        });
      }
    }
  }
  return {
    strategy: "missing",
    status: workItems.length > 0 ? "needs_translation" : blockedItems.length > 0 ? "blocked" : "complete",
    keysWithMissingTranslations,
    missingLanguagePairs,
    translatableKeys: workItems.length,
    translatableLanguagePairs: workItems.reduce(
      (total, item) => total + item.languages.length,
      0
    ),
    blockedKeys: blockedItems.length,
    workItems,
    blockedItems
  };
}

function exitAfterFlush(code) {
  return new Promise(() => {
    process.stdout.write("", () => process.exit(code));
  });
}

async function writeFile(file, content) {
  await fs__default.mkdir(path$1.dirname(file), { recursive: true });
  await fs__default.writeFile(file, content, "utf-8");
}

function getTargetLanguageCodes(languages) {
  return languages.filter((language) => !language.isSource).map((language) => language.code);
}

async function initProject(host, accessToken) {
  console.info("Initializing new Babli project...\n");
  const orgs = await listCliOrganizations(host, accessToken);
  if (orgs.length === 0) {
    console.error(
      `You don't have access to any organizations. Please create one at ${host}`
    );
    process.exit(1);
  }
  let selectedOrgId;
  if (orgs.length === 1) {
    selectedOrgId = orgs[0].id;
    console.info(`Using organization: ${orgs[0].name}`);
  } else {
    selectedOrgId = await select({
      message: "Select an organization:",
      choices: orgs.map((org) => ({
        name: org.name,
        value: org.id,
        description: `${org.projects.length} project(s)`
      }))
    });
  }
  const projectName = await input({
    message: "Enter project name:",
    default: "My App",
    validate: (value) => {
      if (!value.trim()) {
        return "Project name is required";
      }
      return true;
    }
  });
  console.info("\nScanning for existing translation files...");
  const detectedFiles = await findTranslationFiles(
    CliFileApi,
    ".",
    (message) => console.info(`  ${message}`)
  );
  let translationFilesConfig;
  if (detectedFiles.length > 0) {
    console.info(`
\u2705 Found ${detectedFiles.length} translation file(s).`);
    const generatedConfig = generateTranslationConfig(detectedFiles);
    const selectedPaths = await checkbox({
      message: "Select the translation file patterns to include (unselect any wrongly detected ones):",
      choices: generatedConfig.map((entry) => ({
        name: entry.languages ? `${entry.path}  (${entry.languages.join(", ")})` : entry.path,
        value: entry.path,
        checked: true
      })),
      pageSize: 20
    });
    const selected = generatedConfig.filter(
      (entry) => selectedPaths.includes(entry.path)
    );
    if (selected.length > 0) {
      translationFilesConfig = selected;
      console.info(`
\u{1F4C1} Using ${selected.length} pattern(s)`);
    } else {
      translationFilesConfig = [{ path: "locales/{{lang}}.json" }];
      console.info("\n\u{1F4C1} No patterns selected \u2014 using default configuration");
    }
  } else {
    console.info("  No translation files found");
    translationFilesConfig = [{ path: "locales/{{lang}}.json" }];
    console.info("\n\u{1F4C1} Using default configuration");
  }
  console.info("Creating project...");
  const project = await createCliProject(host, accessToken, {
    name: projectName,
    orgId: selectedOrgId,
    type: "key"
  });
  const config = {
    projectId: project.id,
    host,
    translationFiles: translationFilesConfig
  };
  await writeFile("babli.json", JSON.stringify(config, null, 2));
  console.info(`
\u2705 Project created successfully!`);
  console.info(`\u{1F4C1} Config saved to babli.json`);
  console.info(`\u{1F310} View your project: ${host}/app/project/${project.id}`);
  if (detectedFiles.length > 0) {
    console.info(`
Next steps:`);
    console.info(`1. Run 'babli push' to upload your existing translations`);
    console.info(`2. Prepare and save key descriptions from code usages`);
    console.info(`3. Translate at ${host}/app/project/${project.id}/translate`);
    console.info(`4. Run 'babli pull' to download completed translations`);
  } else {
    console.info(`
Next steps:`);
    console.info(`1. Add translation files to the locales/ directory`);
    console.info(`2. Run 'babli push' to upload your translations`);
    console.info(`3. Prepare and save key descriptions from code usages`);
    console.info(`4. Translate at ${host}/app/project/${project.id}/translate`);
    console.info(`5. Run 'babli pull' to download completed translations`);
  }
  console.info(`
${agentTranslationGuidance}`);
}

async function pollTranslationJob(host, projectId, accessToken, jobId, timeoutSeconds, flags, includeProcesses = false) {
  const startTime = Date.now();
  const timeoutMs = timeoutSeconds * 1e3;
  let interval = 2e3;
  let lastStatus;
  while (true) {
    const elapsed = Date.now() - startTime;
    if (elapsed > timeoutMs) {
      return {
        status: "timeout",
        progress: lastStatus?.progress ?? 0,
        total: lastStatus?.total ?? 0,
        finished: lastStatus?.finished ?? 0,
        failed: lastStatus?.failed ?? 0,
        failures: lastStatus?.failures ?? [],
        formatWarningCount: lastStatus?.formatWarningCount,
        creditsCharged: lastStatus?.creditsCharged,
        creditsRefunded: lastStatus?.creditsRefunded,
        creditsNet: lastStatus?.creditsNet,
        resultCounts: lastStatus?.resultCounts,
        failedKeys: lastStatus?.failedKeys,
        processes: lastStatus?.processes
      };
    }
    const status = await fetchJobStatus(
      host,
      projectId,
      accessToken,
      jobId,
      includeProcesses
    );
    lastStatus = status;
    if (!flags.json) {
      process.stdout.write(
        `\r  ${Dim}Progress: ${status.progress}% (${status.finished}/${status.total})${Reset}  `
      );
    }
    if (status.status === "complete" || status.status === "failed") {
      if (!flags.json) {
        process.stdout.write("\n");
      }
      return { ...status, status: status.status };
    }
    await sleep(interval);
    if (elapsed > 1e4) interval = 5e3;
    if (elapsed > 6e4) interval = 1e4;
  }
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printJobProcesses(processes) {
  for (const process of processes) {
    console.info(
      `  ${process.process_id}  ${process.status}  ${process.created_at ?? "unknown start"}${process.finished_at ? ` \u2192 ${process.finished_at}` : ""}`
    );
  }
}

function printTranslationFollowUp(followUp) {
  console.info(
    `Question follow-up: ${followUp.questions_status}; ${followUp.questions.length} unanswered. Linguistic review: not requested.`
  );
  for (const question of followUp.questions) {
    console.info(
      `[${question.languageCode}] ${question.namespace ? `${question.namespace}:` : ""}${question.keyName}: ${question.question}${question.relevance === "earlier" ? " (earlier run; check relevance)" : ""}`
    );
  }
  for (const action of followUp.next_actions) console.info(action.reason);
}

function printTranslationJobReport(status) {
  const counts = status.resultCounts;
  if (counts) {
    console.info(
      `Results: ${counts.saved}/${counts.total} key/language pairs saved (${counts.changed} changed, ${counts.unchanged} unchanged, ${counts.unapplied} unapplied, ${counts.unknown} unknown); ${counts.pending} pending, ${counts.failed} failed, ${counts.missing} missing.`
    );
  }
  if (status.creditsCharged && status.creditsRefunded && status.creditsNet) {
    console.info(
      `Credits: ${(status.creditsCharged.total / 100).toFixed(2)} charged, ${(status.creditsRefunded.total / 100).toFixed(2)} refunded, ${(status.creditsNet.total / 100).toFixed(2)} net.`
    );
  }
}

function buildTranslationFollowUp(questions, scope = {}) {
  const selections = scope.jobId ? [["--job", scope.jobId]] : scope.pairs ? scope.pairs.map((pair) => [
    "--key-id",
    pair.keyId,
    "--languages",
    pair.languages.join(",")
  ]) : scope.keyIds?.length === 0 ? [] : [
    [
      ...(scope.keyIds ?? []).flatMap((id) => ["--key-id", id]),
      ...(scope.keys ?? []).flatMap((key) => ["--key", key]),
      ...(scope.namespaces ?? []).flatMap((namespace) => [
        "--namespace",
        namespace
      ]),
      ...scope.languages?.length ? ["--languages", scope.languages.join(",")] : []
    ]
  ];
  return {
    questions_status: "checked",
    questions,
    review_status: "not_requested",
    next_actions: [
      ...questions.length ? [
        {
          command: [
            "babli",
            "questions",
            "--answers-file",
            "answers.json",
            "--json",
            "--no-interaction"
          ],
          reason: "Inspect each question against repository evidence. Save supported answers using the listed identifiers; ask the user about unknown product facts. Earlier questions may no longer apply. Saving answers does not verify wording or authorize paid work.",
          paid: false
        }
      ] : [],
      ...selections.map((args) => ({
        command: ["babli", "quality", "check", ...args, "--estimate", "--json"],
        reason: "The complete agent workflow includes linguistic review. Estimate the selected scope, then submit only within the remaining authorized --max-credits budget. Evaluate each finding against evidence; report unresolved judgments instead of applying every suggestion.",
        paid: false
      }))
    ]
  };
}

async function readTranslationFollowUp(context, scope, pending = false) {
  if (pending)
    return {
      questions_status: "pending",
      questions: [],
      review_status: "not_requested",
      next_actions: scope.jobId ? [
        {
          command: ["babli", "job", scope.jobId, "--wait", "--json"],
          reason: "Wait for the existing job before evaluating its final questions. Do not resubmit translation.",
          paid: false
        }
      ] : []
    };
  try {
    return buildTranslationFollowUp(
      await fetchQuestions(
        context.host,
        context.projectId,
        context.accessToken,
        scope
      ),
      scope
    );
  } catch (error) {
    return {
      questions_status: "unavailable",
      questions: [],
      review_status: "not_requested",
      error: error instanceof Error ? error.message : "Could not fetch questions",
      next_actions: [
        {
          command: [
            "babli",
            "questions",
            ...scope.jobId ? ["--job", scope.jobId] : [],
            "--json"
          ],
          reason: "Question discovery failed. Retry inspection before declaring the workflow finished.",
          paid: false
        }
      ]
    };
  }
}

function reportFormatWarnings(count) {
  if (count) {
    console.info(
      `${FgYellow}${count} message format warnings. Review the generated translations in Babli.${Reset}`
    );
  }
}

function serializeChargedCredits(credits) {
  if (!credits) return void 0;
  return {
    units: credits.total,
    monthly_units: credits.monthly,
    persistent_units: credits.persistent,
    unit_scale: 100,
    display: credits.total / 100
  };
}

function serializeTranslationJobReport(status) {
  return {
    result_counts: status.resultCounts,
    failed_keys: status.failedKeys?.map(({ keyId, languageCode }) => ({
      key_id: keyId,
      language_code: languageCode
    })),
    credits_charged: serializeChargedCredits(status.creditsCharged),
    credits_refunded: serializeChargedCredits(status.creditsRefunded),
    credits_net: serializeChargedCredits(status.creditsNet)
  };
}

async function jobCommand(ctx, options) {
  const status = options.wait ? await pollTranslationJob(
    ctx.host,
    ctx.projectId,
    ctx.accessToken,
    options.jobId,
    options.timeout,
    ctx.flags,
    options.processes
  ) : await fetchJobStatus(
    ctx.host,
    ctx.projectId,
    ctx.accessToken,
    options.jobId,
    options.processes
  );
  const followUp = await readTranslationFollowUp(
    ctx,
    { jobId: options.jobId },
    status.status !== "complete" && status.status !== "failed"
  );
  if (ctx.flags.json) {
    console.info(
      JSON.stringify(
        {
          version: 1,
          command: "job",
          follow_up: followUp,
          status: status.status,
          job_id: options.jobId,
          counts: {
            total: status.total,
            finished: status.finished,
            failed: status.failed,
            progress: status.progress
          },
          processes: options.processes ? status.processes : void 0,
          process_counts: {
            total: status.total,
            finished: status.finished,
            failed: status.failed
          },
          ...serializeTranslationJobReport(status),
          failures: status.failures.length > 0 ? status.failures : void 0,
          format_warning_count: status.formatWarningCount ?? 0
        },
        null,
        2
      )
    );
    return status.status === "failed" || status.status === "timeout" ? 2 : 0;
  }
  printTranslationFollowUp(followUp);
  if (status.status === "complete") {
    console.info(
      `${FgGreen}Job complete: ${status.finished}/${status.total} processes finished.${Reset}`
    );
  } else if (status.status === "failed") {
    console.info(
      `${FgYellow}Job finished with failures: ${status.failed}/${status.total} failed.${Reset}`
    );
    for (const failure of status.failures) {
      console.info(`  ${failure.process_id}: ${failure.message}`);
    }
  } else if (status.status === "timeout") {
    console.info(`${FgYellow}Still running. Job continues on server.${Reset}`);
    console.info(
      `Run ${Bold}babli job ${options.jobId} --wait${Reset} to keep waiting.`
    );
  } else {
    console.info(
      `Job ${status.status}: ${status.finished}/${status.total} processes finished.`
    );
  }
  if (status.status !== "failed") {
    for (const failure of status.failures) {
      console.info(`  ${failure.process_id}: ${failure.message}`);
    }
  }
  if (options.processes && status.processes)
    printJobProcesses(status.processes);
  printTranslationJobReport(status);
  reportFormatWarnings(status.formatWarningCount);
  return status.status === "failed" || status.status === "timeout" ? 2 : 0;
}

async function jobListCommand(ctx, options) {
  const query = new URLSearchParams({
    limit: String(options.limit),
    offset: String(options.offset)
  });
  if (options.processes) query.set("processes", "1");
  const page = await requestCliJson(
    `${ctx.host}/api/cli/${ctx.projectId}/job?${query}`,
    {
      headers: { Authorization: `Bearer ${ctx.accessToken}` }
    }
  );
  if (ctx.flags.json) {
    printJson({ version: 1, command: "job_list", status: "ok", ...page });
    return;
  }
  if (!page.jobs.length) console.info("No translation jobs on this page.");
  for (const job of page.jobs) {
    const scope = job.scope ? `  ${job.scope.keys} keys (${job.scope.languages.join(", ")})` : "";
    const counts = job.process_counts;
    console.info(
      `${job.job_id}  ${job.created_at ?? "unknown date"}  ${job.status}  ${counts.finished}/${counts.total} processes finished, ${counts.failed} failed${scope}`
    );
    if (job.processes) printJobProcesses(job.processes);
  }
  if (page.next_offset !== null)
    console.info(`Next page: --offset ${page.next_offset}`);
}

var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, key + "" , value);
class KeyDescriptionBatchError extends Error {
  constructor(report, cause) {
    super(
      `Description batch ${report.failure.batch} failed after ${report.completed_batches} completed batches: ${report.error.message}. ${report.failure.recovery}`,
      { cause }
    );
    __publicField(this, "report", report);
    this.name = "KeyDescriptionBatchError";
  }
}

const nonblankStringSchema = stringType().refine((value) => value.trim().length > 0, "Must not be blank");
const languageSchema = stringType().trim().min(1);
const descriptionSchema = stringType().max(2e4);
const descriptionItemSchema = objectType({
  keyId: stringType().uuid(),
  expectedDescription: stringType().nullable(),
  expectedSourceVersionId: stringType().uuid(),
  description: descriptionSchema.refine(
    (value) => value.trim().length > 0,
    "Description must not be blank"
  )
});
function validateUniqueKeyIds({ items }, context) {
  const seen = /* @__PURE__ */ new Set();
  for (const [index, item] of items.entries()) {
    const identity = item.keyId.toLowerCase();
    if (seen.has(identity)) {
      context.addIssue({
        code: ZodIssueCode.custom,
        path: ["items", index, "keyId"],
        message: "Duplicate key ID"
      });
    }
    seen.add(identity);
  }
}
objectType({
  language: languageSchema,
  dryRun: booleanType(),
  items: arrayType(descriptionItemSchema).min(1).max(100)
}).superRefine(validateUniqueKeyIds);
const keyDescriptionBatchResultSchema = objectType({
  items: arrayType(
    objectType({
      keyId: stringType().uuid(),
      status: enumType(["updated", "would_update", "unchanged"])
    })
  )
});
objectType({
  conflicts: arrayType(
    objectType({
      keyId: stringType().uuid(),
      reason: enumType([
        "key_not_found",
        "source_changed",
        "description_changed"
      ])
    })
  )
});
const unresolvedItemSchema = objectType({
  keyId: stringType().uuid(),
  status: literalType("unresolved"),
  reason: nonblankStringSchema,
  description: neverType().optional()
}).refine((item) => !Object.hasOwn(item, "description"), {
  path: ["description"],
  message: "Unresolved items must not contain a description"
}).transform(({ keyId, status, reason }) => ({ keyId, status, reason }));
const keyDescriptionFileSchema = objectType({
  version: literalType(1),
  projectId: stringType().uuid(),
  language: languageSchema,
  items: arrayType(
    unionType([
      descriptionItemSchema.extend({
        status: literalType("drafted").optional()
      }),
      unresolvedItemSchema
    ])
  ).max(1e5)
}).superRefine(validateUniqueKeyIds);

async function keyDescriptionFileCommand(ctx, options) {
  const parsed = keyDescriptionFileSchema.safeParse(
    JSON.parse(await fs$1.readFile(options.file, "utf8"))
  );
  if (!parsed.success) {
    throw new CliRequestError({
      message: "Invalid descriptions file.",
      code: "invalid_description_file",
      details: parsed.error.issues
    });
  }
  const file = parsed.data;
  if (file.projectId.toLowerCase() !== ctx.projectId.toLowerCase()) {
    throw new CliRequestError({
      message: "The descriptions file projectId does not match babli.json.",
      code: "project_mismatch"
    });
  }
  const items = [];
  for (const item of file.items) {
    if (item.status === "unresolved") continue;
    items.push({
      keyId: item.keyId,
      expectedDescription: item.expectedDescription,
      expectedSourceVersionId: item.expectedSourceVersionId,
      description: item.description
    });
  }
  const report = {
    version: 1,
    command: "key_update",
    status: options.dryRun ? "dry_run" : "updated",
    project_id: ctx.projectId,
    language: file.language,
    dry_run: options.dryRun,
    completed_batches: 0,
    total_batches: Math.ceil(items.length / 100),
    counts: {
      total: file.items.length,
      skipped_unresolved: file.items.length - items.length,
      updated: 0,
      would_update: 0,
      unchanged: 0,
      pending: items.length
    }
  };
  for (let offset = 0; offset < items.length; offset += 100) {
    const batch = items.slice(offset, offset + 100);
    try {
      const body = await requestCliJson(
        `${ctx.host}/api/cli/${ctx.projectId}/keys/descriptions`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${ctx.accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            language: file.language,
            dryRun: options.dryRun,
            items: batch
          })
        }
      );
      const result = keyDescriptionBatchResultSchema.safeParse(body);
      if (!result.success) throw invalidResult();
      const expectedIds = new Set(batch.map((item) => item.keyId));
      for (const item of result.data.items) {
        if (!expectedIds.delete(item.keyId) || (options.dryRun ? item.status === "updated" : item.status === "would_update"))
          throw invalidResult();
      }
      if (expectedIds.size !== 0) throw invalidResult();
      for (const item of result.data.items) report.counts[item.status]++;
      report.counts.pending -= batch.length;
      report.completed_batches++;
    } catch (cause) {
      throw new KeyDescriptionBatchError(
        {
          ...report,
          status: "error",
          error: serializeCliError(cause),
          failure: {
            batch: report.completed_batches + 1,
            key_ids: batch.map((item) => item.keyId),
            recovery: "Rerun the same file to resume; for conflicts, export fresh keys and review changed entries before retrying."
          }
        },
        cause
      );
    }
  }
  if (ctx.flags.json) {
    printJson(report);
  } else {
    console.info(
      `${report.counts.updated} updated, ${report.counts.would_update} would update, ${report.counts.unchanged} unchanged, ${report.counts.skipped_unresolved} unresolved skipped (${report.completed_batches} batches).`
    );
  }
}
function invalidResult() {
  return new CliRequestError({
    message: "Invalid description batch response; batch outcome is unconfirmed.",
    code: "invalid_response"
  });
}

const keyContextSchema = objectType({
  keyId: stringType().uuid(),
  key: stringType(),
  namespace: stringType(),
  source: stringType(),
  description: stringType().nullable(),
  sourceText: stringType().nullable(),
  sourceVersionId: stringType().uuid().nullable()
});
const keyContextPageSchema = objectType({
  keys: arrayType(keyContextSchema),
  nextCursor: stringType().uuid().nullable()
});
objectType({
  version: literalType(1),
  projectId: stringType().uuid(),
  language: stringType().trim().min(1),
  keys: arrayType(keyContextSchema)
});

async function keyExportCommand(ctx, options) {
  const language = options.language.trim();
  if (!language || !options.output.trim()) {
    throw new Error("Provide nonblank --language and --output values.");
  }
  const keys = [];
  const keyIds = /* @__PURE__ */ new Set();
  const cursors = /* @__PURE__ */ new Set();
  let cursor = null;
  do {
    const query = new URLSearchParams({
      language,
      limit: "500"
    });
    if (cursor !== null) query.set("cursor", cursor);
    const body = await requestCliJson(
      `${ctx.host}/api/cli/${ctx.projectId}/keys/export?${query}`,
      { headers: { Authorization: `Bearer ${ctx.accessToken}` } }
    );
    const parsed = keyContextPageSchema.safeParse(body);
    if (!parsed.success || parsed.data.keys.length > 500) {
      throw invalidResponse("Invalid key export response.");
    }
    const page = parsed.data;
    for (const key of page.keys) {
      if (keyIds.has(key.keyId))
        throw invalidResponse(`Duplicate exported key: ${key.keyId}`);
      keyIds.add(key.keyId);
      keys.push(key);
    }
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (page.keys.length === 0 || cursors.has(cursor)) {
        throw invalidResponse("Key export pagination did not advance.");
      }
      cursors.add(cursor);
    }
  } while (cursor !== null);
  const exported = {
    version: 1,
    projectId: ctx.projectId,
    language,
    keys
  };
  const output = await writeJsonFile(options.output, exported);
  if (ctx.flags.json) {
    printJson({
      version: 1,
      command: "key_export",
      status: "exported",
      output,
      count: keys.length
    });
  } else {
    console.info(`Exported ${keys.length} keys to ${output}.`);
  }
}
function invalidResponse(message) {
  return new CliRequestError({ message, code: "invalid_response" });
}

const stateSchema = objectType({
  key: stringType(),
  namespace: stringType(),
  source: stringType()
}).strict();
const itemSchema = objectType({
  keyId: stringType().uuid(),
  expectedKey: stringType(),
  expectedNamespace: stringType(),
  expectedSource: stringType(),
  to: stringType().refine((value) => value.trim().length > 0, "Key must not be blank"),
  toNamespace: stringType().optional(),
  toSource: stringType().optional()
}).strict();
const manifestSchema = objectType({
  version: literalType(1),
  projectId: stringType().uuid(),
  items: arrayType(itemSchema).min(1).max(1e3)
}).strict();
function validateIds(input, context) {
  const seen = /* @__PURE__ */ new Set();
  for (const [index, item] of input.items.entries()) {
    const id = item.keyId.toLowerCase();
    if (seen.has(id)) context.addIssue({
      code: ZodIssueCode.custom,
      path: ["items", index, "keyId"],
      message: "Duplicate key ID"
    });
    seen.add(id);
  }
}
const keyRenameFileSchema = manifestSchema.superRefine(validateIds);
manifestSchema.extend({
  dryRun: booleanType()
}).strict().superRefine(validateIds);
const keyRenameResultSchema = objectType({
  items: arrayType(objectType({
    index: numberType().int().nonnegative(),
    key_id: stringType().uuid(),
    status: enumType(["renamed", "would_rename", "unchanged"]),
    from: stateSchema,
    to: stateSchema
  }).strict()).max(1e3)
}).strict();

function keyRenameStates(item) {
  return {
    from: { key: item.expectedKey, namespace: item.expectedNamespace, source: item.expectedSource },
    to: { key: item.to, namespace: item.toNamespace ?? item.expectedNamespace, source: item.toSource ?? item.expectedSource }
  };
}

function keyRenamePaths(file, configs, languages) {
  return file.items.map((item, index) => {
    const states = keyRenameStates(item);
    const result = { index, key_id: item.keyId.toLowerCase(), from: [], to: [] };
    for (const side of ["from", "to"]) {
      for (const config of configs) {
        if (config.transform) continue;
        const localLanguages = config.languages ?? languages.map((language) => Object.entries(config.mapLocalToRemote ?? {}).find(([, remote]) => remote === language)?.[0] ?? language);
        for (const language of localLanguages) {
          try {
            const path = resolveTranslationPath(config, states[side], language);
            if (path !== null && !result[side].includes(path)) result[side].push(path);
          } catch (cause) {
            if (side === "from") continue;
            throw new CliRequestError({ code: "invalid_destination_path", message: cause instanceof Error ? cause.message : String(cause), details: { index, key_id: item.keyId, side }, cause });
          }
        }
      }
    }
    return result;
  });
}

async function validateKeyRenamePull(file, configs, project, serverKeys) {
  const targets = new Map(
    file.items.map((item) => [
      item.keyId.toLowerCase(),
      keyRenameStates(item).to
    ])
  );
  const mergedKeysByKeyByNamespace = {};
  gatherServerKeys({
    allServerKeys: serverKeys.map((key) => ({
      ...key,
      ...targets.get(key.id.toLowerCase())
    })),
    mergedKeysByKeyByNamespace,
    getLangCode: makeGetLangCode(project.languages),
    getFilePatternOrPath: () => void 0,
    mergedKeysInLocalOrder: {}
  });
  try {
    await prepareFilesToPull({
      mergedKeysByKeyByNamespace,
      mergedKeysInLocalOrder: {},
      translationFilesConfig: configs,
      allLanguages: project.languages,
      emptyValueString: null,
      selectedKeys: void 0,
      allFilesByPattern: {},
      keepLocalOnly: false
    });
  } catch (cause) {
    throw new CliRequestError({
      code: "invalid_rename_output",
      message: `The rename cannot be pulled with this configuration: ${cause instanceof Error ? cause.message : String(cause)}`,
      cause
    });
  }
}

async function keyRenameFileCommand(ctx, options, configs) {
  let content;
  if (options.file === "-") {
    if (stdin$1.isTTY)
      throw new CliRequestError({
        code: "invalid_rename_file",
        message: "Pipe a JSON manifest to --file -."
      });
    stdin$1.setEncoding("utf8");
    content = "";
    for await (const chunk of stdin$1) content += String(chunk);
  } else {
    content = await fs$1.readFile(options.file, "utf8");
  }
  let json;
  try {
    json = JSON.parse(content);
  } catch (cause) {
    throw new CliRequestError({
      code: "invalid_rename_file",
      message: "The rename manifest is not valid JSON.",
      cause
    });
  }
  const parsed = keyRenameFileSchema.safeParse(json);
  if (!parsed.success)
    throw new CliRequestError({
      code: "invalid_rename_file",
      message: "Invalid rename manifest.",
      details: parsed.error.issues
    });
  const file = parsed.data;
  if (file.projectId.toLowerCase() !== ctx.projectId.toLowerCase())
    throw new CliRequestError({
      code: "project_mismatch",
      message: "The rename manifest does not match the configured project."
    });
  const project = await fetchProjectInfo(
    ctx.host,
    ctx.projectId,
    ctx.accessToken
  );
  const fileChanges = keyRenamePaths(
    file,
    configs,
    project.languages.map((language) => language.code)
  );
  const serverKeys = await fetchServerKeys(
    ctx.host,
    ctx.projectId,
    ctx.accessToken
  );
  await validateKeyRenamePull(file, configs, project, serverKeys);
  let response;
  try {
    response = await requestCliJson(
      `${ctx.host}/api/cli/${ctx.projectId}/keys/renames`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${ctx.accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ...file, dryRun: options.dryRun })
      }
    );
  } catch (cause) {
    if (!options.dryRun && (!(cause instanceof CliRequestError) || cause.httpStatus === void 0 || cause.httpStatus >= 500 || cause.httpStatus === 408)) {
      throw new CliRequestError({
        code: "outcome_unknown",
        message: "The rename outcome is unconfirmed. Rerun the same manifest safely to confirm it.",
        cause
      });
    }
    throw cause;
  }
  const result = keyRenameResultSchema.safeParse(response);
  const invalidResult = () => new CliRequestError({
    code: options.dryRun ? "invalid_response" : "outcome_unknown",
    message: "Invalid rename response; rerun the same manifest to confirm the outcome."
  });
  if (!result.success || result.data.items.length !== file.items.length)
    throw invalidResult();
  const counts = {
    total: file.items.length,
    renamed: 0,
    would_rename: 0,
    unchanged: 0
  };
  for (const [index, item] of result.data.items.entries()) {
    const expected = file.items[index];
    if (!expected) throw invalidResult();
    const { to } = keyRenameStates(expected);
    if (item.index !== index || item.key_id.toLowerCase() !== expected.keyId.toLowerCase() || item.to.key !== to.key || item.to.namespace !== to.namespace || item.to.source !== to.source || (options.dryRun ? item.status === "renamed" : item.status === "would_rename"))
      throw invalidResult();
    counts[item.status]++;
  }
  const nextActions = options.dryRun ? [] : [
    {
      command: ["babli", "pull", "--json", "--no-interaction"],
      reason: "Pull writes the renamed keys and placements to local files and removes the old names. Do not push before pulling.",
      paid: false
    }
  ];
  if (ctx.flags.json)
    printJson({
      version: 1,
      command: "key_rename",
      status: options.dryRun ? "dry_run" : "renamed",
      project_id: ctx.projectId,
      dry_run: options.dryRun,
      counts,
      items: result.data.items,
      file_changes: fileChanges,
      next_actions: nextActions
    });
  else {
    console.info(
      `${counts.renamed} renamed, ${counts.would_rename} would rename, ${counts.unchanged} unchanged.`
    );
    if (!options.dryRun)
      console.info(
        'Run "babli pull" to update local files. Do not push before pulling.'
      );
  }
}

function fingerprintSyncTranslations(translations) {
  return createHash("sha256").update(
    JSON.stringify(
      Object.entries(translations).filter(([, value]) => value !== null).sort(
        ([left], [right]) => left < right ? -1 : left > right ? 1 : 0
      )
    )
  ).digest("hex");
}

const SYNC_SUMMARY_CAPABILITY = "sync-summary-v1";
const syncManifestKey = objectType({
  key: stringType().min(1),
  namespace: stringType(),
  translations: recordType(
    stringType().min(1).max(50),
    unionType([literalType(""), stringType().regex(/^[a-f0-9]{64}$/)]).nullable()
  )
});
const syncSummaryInput = objectType({
  localKeys: arrayType(
    syncManifestKey.extend({
      fingerprint: stringType().regex(/^[a-f0-9]{64}$/),
      translations: syncManifestKey.shape.translations.optional()
    })
  ).max(25e4),
  localLanguages: arrayType(stringType().min(1).max(50)).max(1e3),
  emptyStringIsMissing: booleanType()
}).strict().refine(
  (input) => new Set(input.localKeys.map(keyIdentity)).size === input.localKeys.length,
  { message: "Local key identities must be unique" }
);
const count = numberType().int().nonnegative();
const syncSummary = objectType({
  newKeys: count,
  changedValues: count,
  newLanguages: count,
  pushLanguages: count,
  pullKeys: count,
  pullTranslations: count,
  pullLanguages: count,
  pullDistinctKeys: count,
  serverOnlyKeys: count,
  needPush: booleanType(),
  needPull: booleanType()
});
const syncSummaryResponse = unionType([
  objectType({ summary: syncSummary }),
  objectType({
    requiredKeys: arrayType(
      syncManifestKey.pick({ key: true, namespace: true })
    )
  })
]).nullable();

function createSyncManifest(local) {
  return Object.values(local.mergedKeysByKeyByNamespace).flatMap(
    (keys) => Object.values(keys).map((key) => ({
      key: key.key,
      namespace: getNamespace$1(key),
      translations: Object.fromEntries(
        Object.entries(key.translations).map(([language, translation]) => {
          const value = translation.local?.value;
          return [
            language,
            value == null ? null : value === "" ? "" : createHash("sha256").update(value).digest("hex")
          ];
        })
      )
    }))
  );
}

async function loadStartupSummary(input) {
  if (!input.capabilities.includes(SYNC_SUMMARY_CAPABILITY))
    return input.fallback();
  const local = await gatherSyncLocalKeys({
    allFilesByPattern: await gatherLocalFiles(
      input.translationFilesConfig,
      CliFileApi
    ),
    keySeparator: input.projectInfo.keySeparator,
    emptyValueString: input.emptyValueString,
    transformConfigs: input.translationFilesConfig.filter(
      (config) => config.transform
    ),
    transforms: input.transforms,
    fileAPI: CliFileApi,
    cwd: process.cwd()
  });
  const manifests = createSyncManifest(local);
  const byName = new Map(manifests.map((key) => [keyIdentity(key), key]));
  const request = syncSummaryInput.safeParse({
    localKeys: manifests.map(({ key, namespace, translations }) => ({
      key,
      namespace,
      fingerprint: fingerprintSyncTranslations(translations)
    })),
    localLanguages: [...local.languagesOnLocal],
    emptyStringIsMissing: input.emptyValueString === ""
  });
  if (!request.success) return input.fallback();
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = syncSummaryResponse.parse(
      await requestCliJson(
        `${input.host}/api/cli/${input.projectId}/syncSummary`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${input.accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(request.data)
        }
      )
    );
    if (!response) return input.fallback();
    if ("summary" in response) return response.summary;
    const required = new Set(
      response.requiredKeys.map((key) => {
        const identity = keyIdentity(key);
        unwrap(byName.get(identity), "Server requested an unknown local key");
        return identity;
      })
    );
    for (const key of request.data.localKeys) {
      if (required.has(keyIdentity(key))) {
        key.translations = unwrap(byName.get(keyIdentity(key))).translations;
      }
    }
  }
  return input.fallback();
}

async function loadTransform(transformPath, cwd) {
  const absolutePath = resolve$1(cwd, transformPath);
  let loaded;
  try {
    loaded = await import(pathToFileURL(absolutePath).href);
  } catch (err) {
    throw new Error(
      `Failed to load transform at "${transformPath}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (typeof loaded !== "object" || loaded === null) {
    throw new Error(
      `Transform at "${transformPath}" did not export a valid module`
    );
  }
  const mod = loaded;
  const transform = mod.default ?? loaded;
  if (typeof transform !== "object" || transform === null || typeof transform.push !== "function" || typeof transform.pull !== "function") {
    throw new Error(
      `Transform at "${transformPath}" must export "push" and "pull" functions`
    );
  }
  return transform;
}

function makePushToServer(host, accessToken) {
  return async function pushToServer({
    projectId,
    newLanguages,
    input
  }) {
    return requestCliJson(
      `${host}/api/cli/${projectId}/addKeysAndTranslations`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          newLanguages,
          input
        })
      }
    );
  };
}

async function projectListCommand(ctx, options) {
  const organizations = await listCliOrganizations(ctx.host, ctx.accessToken);
  const filtered = options.organization ? organizations.filter((org) => org.id === options.organization) : organizations;
  if (ctx.flags.json) {
    printJson({
      command: "project_list",
      organizations: filtered,
      status: "ok",
      version: 1
    });
    return;
  }
  const hasProjects = filtered.some((org) => org.projects.length > 0);
  if (!hasProjects) {
    console.info(`${FgGreen}No projects found.${Reset}`);
    return;
  }
  for (const org of filtered) {
    console.info(`${Bold}${org.name}${Reset} ${org.id}`);
    for (const project of org.projects) {
      console.info(`  ${project.name} ${project.id}`);
    }
  }
}
async function projectCreateCommand(ctx, options) {
  if (options.type !== "key" && options.type !== "document") {
    throw new Error(
      `Invalid --type "${options.type}". Use "key" or "document".`
    );
  }
  const languages = options.languages?.split(",").map((code) => code.trim()).filter((code) => code.length > 0);
  const project = await createCliProject(ctx.host, ctx.accessToken, {
    description: options.description,
    languages,
    name: options.name,
    orgId: options.organization,
    type: options.type
  });
  if (ctx.flags.json) {
    printJson({
      command: "project_create",
      project,
      status: "created",
      version: 1
    });
    return;
  }
  console.info(
    `${FgGreen}Created project:${Reset} ${project.name} (${project.id})`
  );
  console.info(`${ctx.host}/app/project/${project.id}`);
}

function buildAnswerNextActions(pairs) {
  return pairs.map((pair) => ({
    command: ["babli", "key", "get", "--key-id", pair.keyId, "--json"],
    reason: `Inspect the ${pair.languageCode} wording against the saved answer. Run an AI review or request a human review if it needs reassessment.`,
    paid: false
  }));
}

const MAX_TRANSLATION_ANSWERS = 500;
const translationAnswerInput = objectType({
  questionId: stringType().uuid().optional(),
  keyId: stringType().uuid(),
  languageId: stringType().uuid(),
  questionText: stringType().min(1),
  answer: stringType().trim().min(1)
}).strict();
const translationAnswersInput = objectType({
  answers: arrayType(translationAnswerInput).min(1).max(MAX_TRANSLATION_ANSWERS)
}).strict().superRefine(({ answers }, ctx) => {
  const seen = /* @__PURE__ */ new Set();
  for (const [index, answer] of answers.entries()) {
    const identity = answer.questionId ?? JSON.stringify([answer.keyId, answer.languageId, answer.questionText]);
    if (seen.has(identity)) {
      ctx.addIssue({
        code: ZodIssueCode.custom,
        path: ["answers", index],
        message: "Duplicate question in answer batch"
      });
    }
    seen.add(identity);
  }
});

async function questionsCommand(ctx) {
  const fileAnswers = ctx.answersFile === void 0 ? void 0 : translationAnswersInput.parse(
    JSON.parse(await readFile(ctx.answersFile, "utf8"))
  ).answers;
  const questions = ctx.questions ?? await fetchQuestions(ctx.host, ctx.projectId, ctx.accessToken, ctx.scope);
  const answers = fileAnswers ?? [];
  if (ctx.scope && fileAnswers?.some(
    (answer) => !questions.some(
      (question) => (!answer.questionId || question.questionId === answer.questionId) && question.keyId === answer.keyId && question.languageId === answer.languageId && question.question === answer.questionText
    )
  )) {
    throw new Error(
      "Answer file includes questions outside the selected scope. Fetch the scoped questions again."
    );
  }
  const affectedPairs = [];
  let answered = 0;
  let retranslationRequired = false;
  async function saveAnswers() {
    const result = await submitAnswers(
      ctx.host,
      ctx.projectId,
      ctx.accessToken,
      [...answers]
    );
    if (result.answered !== answers.length)
      throw new Error(
        `Server saved ${result.answered} of ${answers.length} answers. Fetch questions again before retrying.`
      );
    retranslationRequired || (retranslationRequired = result.retranslationRequired ?? result.answered > 0);
    affectedPairs.push(...result.affectedPairs ?? []);
    answered += result.answered;
    answers.length = 0;
    if (!ctx.flags.json) {
      console.info(
        `${FgGreen}Saved ${answered} answer(s). Inspect affected wording before authorizing regeneration.${Reset}`
      );
    }
  }
  if (!fileAnswers && !ctx.flags.json) {
    console.info(
      questions.length ? `
${Bold}${questions.length} unanswered question(s):${Reset}
` : `${FgGreen}No unanswered questions.${Reset}`
    );
    for (const question of questions) {
      console.info(
        `${Dim}[${question.languageCode}] ${question.keyName}${Reset}`
      );
      console.info(`  ${question.question}`);
      if (ctx.flags.noInteraction) continue;
      const answer = (await input({ message: "Your answer (press Enter to skip):" })).trim();
      if (answer)
        answers.push({
          ...question.questionId ? { questionId: question.questionId } : {},
          keyId: question.keyId,
          languageId: question.languageId,
          questionText: question.question,
          answer
        });
      if (answers.length === MAX_TRANSLATION_ANSWERS) await saveAnswers();
    }
  }
  if (answers.length) await saveAnswers();
  const followUp = answered ? await readTranslationFollowUp(ctx, ctx.scope ?? {}) : void 0;
  const remaining = followUp?.questions ?? questions;
  if (ctx.flags.json) {
    console.info(
      JSON.stringify(
        {
          version: 1,
          command: "questions",
          status: answered ? "answered" : questions.length ? "skipped" : "none",
          summary: { total: questions.length, answered },
          questions: remaining,
          retranslationRequired,
          affected_pairs: affectedPairs,
          follow_up: followUp,
          next_actions: buildAnswerNextActions(affectedPairs)
        },
        null,
        2
      )
    );
  }
}

function renderPushPreview(plan) {
  const translationCount = Object.values(
    plan.missingTranslationsPerLanguage
  ).reduce((sum, keys) => sum + keys.length, 0);
  console.info("Dry run \u2014 no server changes made.");
  console.info(
    `${plan.newLanguages.length} new languages, ${plan.newKeys.length} new keys, ${translationCount} translations, ${plan.conflicts.length} conflicting values, ${plan.keysToRemove.length} keys to archive.`
  );
  for (const key of plan.newKeys) console.info(`  Add: ${key}`);
  for (const [language, keys] of Object.entries(
    plan.missingTranslationsPerLanguage
  )) {
    for (const key of keys)
      console.info(`  Add translation: ${key} (${language})`);
  }
  for (const conflict of plan.conflicts) {
    console.info(`  Conflict: ${conflict.key} (${conflict.language})`);
  }
  for (const key of plan.keysToRemove)
    console.info(`  Archive: ${formatNamespacedKey(key)}`);
}

function deduplicateByKey(grouped) {
  const seen = /* @__PURE__ */ new Map();
  for (const keys of Object.values(grouped)) {
    for (const key of keys) {
      const comparisonKey = getComparisonKey(key);
      if (!seen.has(comparisonKey)) {
        seen.set(comparisonKey, key);
      }
    }
  }
  return [...seen.values()];
}
function renderSection(lines, keys, termWidth, full, options) {
  const limit = full ? keys.length : 10;
  const { text, hiddenCount } = renderKeyCards(keys, termWidth, {
    limit,
    showDiff: options?.showDiff,
    onlyChanges: options?.onlyChanges
  });
  lines.push(text);
  if (hiddenCount > 0) {
    lines.push(
      `    ${Dim}... and ${hiddenCount} more. Run with --full for complete list.${Reset}`
    );
  }
}
function renderStatusHuman(comparison, status, opts) {
  const termWidth = process.stdout.columns ?? 80;
  const lines = [];
  const allLanguages = [
    ...status.languages.synced,
    ...status.languages.localOnly,
    ...status.languages.serverOnly
  ];
  lines.push("");
  lines.push(`${Bold}Babli Sync Status${Reset}`);
  lines.push("");
  lines.push(`  Languages: ${allLanguages.join(", ")}`);
  const newKeysOnServer = Object.values(comparison.missingKeysOnServer);
  const newKeyNamesOnServer = new Set(
    newKeysOnServer.map((key) => getComparisonKey(key))
  );
  const missingTranslationsKeys = deduplicateByKey(
    comparison.missingTranslationsOnServerPerLanguage
  ).filter((k) => !newKeyNamesOnServer.has(getComparisonKey(k)));
  const changedKeys = deduplicateByKey(
    comparison.differentTranslationsLanguage
  );
  const newKeysOnLocal = Object.values(comparison.missingKeysOnLocal);
  const newKeyNamesOnLocal = new Set(
    newKeysOnLocal.map((key) => getComparisonKey(key))
  );
  const missingTranslationsLocalKeys = deduplicateByKey(
    comparison.missingTranslationsOnLocalPerLanguage
  ).filter((k) => !newKeyNamesOnLocal.has(getComparisonKey(k)));
  const hasPush = newKeysOnServer.length > 0 || changedKeys.length > 0 || missingTranslationsKeys.length > 0;
  const hasPull = newKeysOnLocal.length > 0 || missingTranslationsLocalKeys.length > 0;
  if (!hasPush && !hasPull && status.languages.serverOnly.length === 0) {
    lines.push("");
    lines.push(`  ${FgGreen}Local files and Babli are in sync.${Reset}`);
    renderCoverage(lines, opts.coverage, opts.full);
    lines.push("");
    return lines.join("\n");
  }
  if (hasPush) {
    lines.push("");
    lines.push(`  ${FgGreen}${Bold}\u2B06 TO PUSH${Reset}`);
    if (newKeysOnServer.length > 0) {
      lines.push("");
      lines.push(`  ${FgGreen}${newKeysOnServer.length} new keys:${Reset}`);
      renderSection(lines, newKeysOnServer, termWidth, opts.full);
    }
    if (changedKeys.length > 0) {
      lines.push("");
      lines.push(`  ${FgYellow}${changedKeys.length} changed values:${Reset}`);
      renderSection(lines, changedKeys, termWidth, opts.full, {
        showDiff: true,
        onlyChanges: true
      });
    }
    if (missingTranslationsKeys.length > 0) {
      const totalCount = Object.values(
        comparison.missingTranslationsOnServerPerLanguage
      ).reduce(
        (s, keys) => s + keys.filter((k) => !newKeyNamesOnServer.has(getComparisonKey(k))).length,
        0
      );
      lines.push("");
      lines.push(
        `  ${FgGreen}${totalCount} missing translations across ${missingTranslationsKeys.length} keys:${Reset}`
      );
      renderSection(lines, missingTranslationsKeys, termWidth, opts.full, {
        onlyChanges: true
      });
    }
  }
  if (hasPull) {
    lines.push("");
    lines.push(`  ${FgBlue}${Bold}\u2B07 TO PULL${Reset}`);
    if (newKeysOnLocal.length > 0) {
      lines.push("");
      lines.push(
        `  ${FgBlue}${newKeysOnLocal.length} new keys from server:${Reset}`
      );
      renderSection(lines, newKeysOnLocal, termWidth, opts.full);
    }
    if (missingTranslationsLocalKeys.length > 0) {
      const totalCount = Object.values(
        comparison.missingTranslationsOnLocalPerLanguage
      ).reduce(
        (s, keys) => s + keys.filter((k) => !newKeyNamesOnLocal.has(getComparisonKey(k))).length,
        0
      );
      lines.push("");
      lines.push(
        `  ${FgBlue}${totalCount} translations available across ${missingTranslationsLocalKeys.length} keys:${Reset}`
      );
      renderSection(lines, missingTranslationsLocalKeys, termWidth, opts.full, {
        onlyChanges: true
      });
    }
  }
  if (status.languages.serverOnly.length > 0) {
    lines.push("");
    lines.push(
      `  ${FgYellow}Languages on server not in local files: ${status.languages.serverOnly.join(", ")}${Reset}`
    );
  }
  renderCoverage(lines, opts.coverage, opts.full);
  lines.push("");
  return lines.join("\n");
}
function renderStatusJson(status, coverage, filter, warnings = []) {
  const totalMissingTranslationsToPush = Object.values(
    status.toPush.missingTranslations
  ).reduce((sum, keys) => sum + keys.length, 0);
  const totalMissingTranslationsToPull = Object.values(
    status.toPull.missingTranslations
  ).reduce((sum, keys) => sum + keys.length, 0);
  return JSON.stringify(
    {
      version: 1,
      command: "status",
      ...warnings.length ? { warnings } : {},
      status: status.needPush || status.needPull ? "has_changes" : "clean",
      filter: {
        applied: (filter?.keys.length ?? 0) > 0 || (filter?.namespaces.length ?? 0) > 0,
        keys: filter?.keys ?? [],
        namespaces: filter?.namespaces ?? []
      },
      summary: {
        languages: status.languages.synced.concat(
          status.languages.localOnly,
          status.languages.serverOnly
        )
      },
      to_push: {
        new_keys: status.toPush.newKeys.map((k) => ({
          key: k.key,
          namespace: k.namespace
        })),
        changed_values: status.toPush.changedValues.map((c) => ({
          key: c.key,
          language: c.language,
          local: c.localValue,
          server: c.serverValue
        })),
        missing_translations: status.toPush.missingTranslations
      },
      to_pull: {
        missing_keys: status.toPull.missingKeys.map((k) => ({
          key: k.key,
          namespace: k.namespace
        })),
        missing_translations: status.toPull.missingTranslations
      },
      issues: {
        server_only_keys: status.issues.serverOnlyKeys.map((key) => ({
          key: key.key,
          namespace: key.namespace,
          label: formatNamespacedKey(key)
        })),
        server_only_languages: status.languages.serverOnly,
        local_only_languages: status.languages.localOnly
      },
      counts: {
        new_keys: status.toPush.newKeys.length,
        changed_values: status.toPush.changedValues.length,
        missing_translations_to_push: totalMissingTranslationsToPush,
        missing_keys_to_pull: status.toPull.missingKeys.length,
        missing_translations_to_pull: totalMissingTranslationsToPull
      },
      translation_coverage: coverage ? {
        strategy: coverage.strategy,
        status: coverage.status,
        summary: {
          keys_with_missing_translations: coverage.keysWithMissingTranslations,
          missing_language_pairs: coverage.missingLanguagePairs,
          translatable_keys: coverage.translatableKeys,
          translatable_language_pairs: coverage.translatableLanguagePairs,
          blocked_keys: coverage.blockedKeys
        },
        work_items: coverage.workItems.map((item) => ({
          key_id: item.keyId,
          key: item.key,
          namespace: item.namespace,
          missing_languages: item.languages
        })),
        blocked_items: coverage.blockedItems.map((item) => ({
          key_id: item.keyId,
          key: item.key,
          namespace: item.namespace,
          missing_languages: item.missingLanguages,
          reason: item.reason
        }))
      } : void 0
    },
    null,
    2
  );
}
function renderCoverage(lines, coverage, full) {
  if (!coverage) return;
  lines.push("");
  lines.push(`  ${Bold}TRANSLATION COVERAGE${Reset}`);
  if (coverage.status === "complete") {
    lines.push(`  ${FgGreen}All target translations are present.${Reset}`);
    return;
  }
  lines.push(
    `  ${FgYellow}${coverage.missingLanguagePairs} missing language pair(s) across ${coverage.keysWithMissingTranslations} key(s).${Reset}`
  );
  const limit = full ? coverage.workItems.length : 10;
  for (const item of coverage.workItems.slice(0, limit)) {
    const label = item.namespace ? `${item.namespace}:${item.key}` : item.key;
    lines.push(`    ${label}: ${item.languages.join(", ")}`);
  }
  if (coverage.workItems.length > limit) {
    lines.push(
      `    ${Dim}... and ${coverage.workItems.length - limit} more. Run with --full for the complete list.${Reset}`
    );
  }
  if (coverage.blockedKeys > 0) {
    lines.push(
      `  ${FgYellow}${coverage.blockedKeys} key(s) are blocked because they have no approved reference translation.${Reset}`
    );
  }
}
function renderPushJson(pushPlan, filter, dryRun = false, warnings = []) {
  const totalTranslations = Object.values(
    pushPlan.missingTranslationsPerLanguage
  ).reduce((sum, keys) => sum + keys.length, 0);
  return JSON.stringify(
    {
      version: 1,
      command: "push",
      ...warnings.length ? { warnings } : {},
      status: dryRun ? "dry_run" : pushPlan.hasChanges ? "pushed" : "nothing_to_push",
      filter: filter ? {
        applied: true,
        patterns: filter.patterns,
        selected_keys: filter.pushed,
        withheld_keys: filter.withheld
      } : { applied: false },
      summary: {
        new_languages: pushPlan.newLanguages.map((l) => l.code),
        new_keys: pushPlan.newKeys,
        translations_per_language: pushPlan.missingTranslationsPerLanguage,
        conflicts: pushPlan.conflicts,
        archived_keys: pushPlan.keysToRemove
      },
      counts: {
        new_languages: pushPlan.newLanguages.length,
        new_keys: pushPlan.newKeys.length,
        translations: totalTranslations,
        conflicts: pushPlan.conflicts.length,
        archived_keys: pushPlan.keysToRemove.length
      }
    },
    null,
    2
  );
}

async function keyListCommand(ctx, options) {
  const result = await listCliKeys(ctx.host, ctx.projectId, ctx.accessToken, {
    includeArchived: options.includeArchived,
    query: options.query
  });
  if (ctx.flags.json) {
    printJson({
      command: "key_list",
      keys: result.keys,
      status: "ok",
      version: 1
    });
    return;
  }
  if (result.keys.length === 0) {
    console.info(`${FgGreen}No keys found.${Reset}`);
    return;
  }
  for (const key of result.keys) {
    console.info(formatKeyLine(key));
  }
}
async function keyGetCommand(ctx, options) {
  const result = await getCliKey(ctx.host, ctx.projectId, ctx.accessToken, {
    includeArchived: options.includeArchived,
    locator: makeLocator(options)
  });
  if (ctx.flags.json) {
    printJson({
      command: "key_get",
      key: result.key,
      status: "ok",
      version: 1
    });
    return;
  }
  console.info(formatKeyLine(result.key));
  for (const translation of result.key.translations) {
    console.info(
      `  ${translation.language?.code ?? translation.languageId}: ${translation.currentVersion.value ?? ""}`
    );
  }
}
async function keyAddCommand(ctx, options) {
  if (!options.key) {
    throw new Error("Missing --key");
  }
  const result = await addCliKey(ctx.host, ctx.projectId, ctx.accessToken, {
    description: options.description,
    key: options.key,
    namespace: options.namespace ?? "",
    source: options.source ?? "",
    translations: parseTranslations(options.translation ?? [])
  });
  if (ctx.flags.json) {
    printJson({
      command: "key_add",
      key: result.key,
      status: "created",
      version: 1
    });
    return;
  }
  console.info(`${FgGreen}Created key:${Reset} ${formatKeyLine(result.key)}`);
}
async function keyUpdateCommand(ctx, options) {
  const result = await updateCliKey(ctx.host, ctx.projectId, ctx.accessToken, {
    description: options.description,
    locator: makeLocator(options),
    namespace: options.newNamespace,
    source: options.source
  });
  if (ctx.flags.json) {
    printJson({
      command: "key_update",
      key: result.key,
      status: "updated",
      version: 1
    });
    return;
  }
  console.info(`${FgGreen}Updated key:${Reset} ${formatKeyLine(result.key)}`);
}
async function keyRenameCommand(ctx, options) {
  if (!options.to) {
    throw new Error("Missing --to");
  }
  const result = await renameCliKey(ctx.host, ctx.projectId, ctx.accessToken, {
    locator: makeLocator(options),
    to: options.to
  });
  if (ctx.flags.json) {
    printJson({
      command: "key_rename",
      key: result.key,
      status: "renamed",
      version: 1
    });
    return;
  }
  console.info(`${FgGreen}Renamed key:${Reset} ${formatKeyLine(result.key)}`);
}
async function keyArchiveCommand(ctx, options) {
  const result = await archiveCliKey(ctx.host, ctx.projectId, ctx.accessToken, {
    locator: makeLocator(options)
  });
  if (ctx.flags.json) {
    printJson({
      command: "key_archive",
      key: result.key,
      status: "archived",
      version: 1
    });
    return;
  }
  console.info(`${FgGreen}Archived key:${Reset} ${formatKeyLine(result.key)}`);
}
async function keyUnarchiveCommand(ctx, options) {
  const result = await unarchiveCliKey(
    ctx.host,
    ctx.projectId,
    ctx.accessToken,
    {
      locator: makeLocator(options)
    }
  );
  if (ctx.flags.json) {
    printJson({
      command: "key_unarchive",
      key: result.key,
      status: "unarchived",
      version: 1
    });
    return;
  }
  console.info(
    `${FgGreen}Unarchived key:${Reset} ${formatKeyLine(result.key)}`
  );
}
async function translationUpsertCommand(ctx, options) {
  if (!options.language) {
    throw new Error("Missing --language");
  }
  const value = await readValue(options, ctx.flags);
  const result = await upsertCliTranslation(
    ctx.host,
    ctx.projectId,
    ctx.accessToken,
    {
      keyLocator: makeLocator(options),
      languageCode: options.language,
      value
    }
  );
  if (ctx.flags.json) {
    printJson({
      command: "translation_upsert",
      status: "upserted",
      translation: result.translation,
      version: 1
    });
    return;
  }
  console.info(
    `${FgGreen}Upserted translation:${Reset} ${result.translation.id}`
  );
}
function makeLocator(options) {
  if (options.keyId && options.key) {
    throw new Error("Use either --key-id or --key, not both.");
  }
  if (options.keyId) {
    return { keyId: options.keyId };
  }
  if (options.key) {
    return { key: options.key, namespace: options.namespace };
  }
  throw new Error("Provide --key-id or --key.");
}
function parseTranslations(items) {
  return items.map((item) => {
    const separatorIndex = item.indexOf("=");
    if (separatorIndex <= 0) {
      throw new Error(`Invalid --translation value "${item}". Use code=value.`);
    }
    return {
      language: item.slice(0, separatorIndex),
      value: item.slice(separatorIndex + 1)
    };
  });
}
async function readValue(options, flags) {
  const value = await readMutuallyExclusiveValue({
    direct: options.value,
    directName: "--value",
    file: options.valueFile,
    fileName: "--value-file",
    flags,
    required: true
  });
  if (value === void 0) {
    throw new Error("Provide --value or --value-file.");
  }
  return value;
}
function formatKeyLine(key) {
  const namespace = key.namespace ? `${key.namespace}:` : "";
  const archived = key.deleted ? " archived" : "";
  return `${namespace}${key.key} ${key.id}${archived}`;
}

async function collectKeysToRemove(input) {
  const { serverOnlyKeys } = input;
  if (serverOnlyKeys.length === 0) return [];
  if (input.prune) return serverOnlyKeys;
  if (input.noInteraction) return [];
  const preview = serverOnlyKeys.slice(0, 5);
  const remaining = serverOnlyKeys.length - preview.length;
  const keyList = preview.map((key) => formatNamespacedKey(key)).join(", ") + (remaining > 0 ? `, ... +${remaining} more` : "");
  console.info(
    `
  ${FgYellow}${serverOnlyKeys.length} key${serverOnlyKeys.length !== 1 ? "s" : ""} on server not in your local files:${Reset}`
  );
  console.info(`  ${Dim}${keyList}${Reset}
`);
  const action = await select({
    message: "What to do with server-only keys?",
    choices: [
      { value: "keep", name: "Keep on server (do nothing)" },
      { value: "select", name: "View and select which to remove" },
      { value: "remove-all", name: "Remove all from server" }
    ]
  });
  if (action === "keep") return [];
  if (action === "remove-all") {
    return serverOnlyKeys.map((key) => ({
      key: key.key,
      namespace: key.namespace
    }));
  }
  if (action === "select") {
    const removableKeys = new Map(
      serverOnlyKeys.map((key) => [getComparisonKey(key), key])
    );
    const selected = await checkbox({
      message: "Select keys to remove from server:",
      choices: serverOnlyKeys.map((key) => ({
        value: getComparisonKey(key),
        name: formatNamespacedKey(key),
        checked: false
      }))
    });
    if (selected.length > 0) {
      console.info(
        `
  ${Dim}${selected.length} key${selected.length !== 1 ? "s" : ""} selected for removal.${Reset}`
      );
      return selected.flatMap((comparisonKey) => {
        const key = removableKeys.get(comparisonKey);
        if (!key) return [];
        return [{ key: key.key, namespace: key.namespace }];
      });
    }
  }
  return [];
}

function getSyncQuestionScope(input) {
  const languages = input.languages ?? input.targetLanguages;
  if (!input.onlyExisting && !input.selectedKeys && !input.keys?.length && !input.namespaces?.length && !input.keyIds?.length)
    return { languages };
  const selected = input.selectedKeys ?? resolveSelectedKeys(
    input.keys ?? [],
    input.syncResult.mergedKeysByKeyByNamespace,
    input.namespaces ?? []
  );
  const keyIds = Object.values(input.syncResult.mergedKeysByKeyByNamespace).flatMap((keys) => Object.values(keys)).filter(
    (key) => key.server && selected.has(getComparisonKey(key)) && (!input.onlyExisting || key.local) && (!input.keyIds?.length || input.keyIds.includes(key.server.id))
  ).flatMap((key) => key.server ? [key.server.id] : []);
  return { keyIds, languages };
}

function printTranslationBlockers(blocked, full) {
  if (!blocked.length) return;
  console.info(`
${blocked.length} key(s) have blocked translations:`);
  const reasons = {
    missing_approval: "source needs AI review or explicit approval bypass",
    unresolved_concern: "source has unresolved quality concerns",
    missing_source: "source wording is missing",
    primary_source_required: "choose a source with --primary-language"
  };
  for (const item of blocked.slice(0, full ? void 0 : 10)) {
    console.info(
      `  ${item.namespace ? `${item.namespace}:` : ""}${item.key} \u2192 ${item.languages.join(", ")}: ${reasons[item.reason]}`
    );
  }
  if (!full && blocked.length > 10)
    console.info("  Use --full to show all blocked keys.");
}

function sourceApprovalActions() {
  return [
    {
      id: "review_sources",
      label: "Review sources with AI",
      recommended: true,
      flag: "--review-sources",
      requires: ["--max-credits"],
      paid: true
    },
    {
      id: "allow_unapproved_sources",
      label: "Skip source approval and translate",
      recommended: false,
      flag: "--allow-unapproved-sources",
      requires: [],
      paid: true,
      description: "Translation still costs credits; no source-review charge is added."
    }
  ];
}

function sourceReviewApi(context) {
  const receipt = objectType({
    runId: stringType().uuid(),
    requestId: stringType().uuid(),
    creditUnits: numberType().int().nonnegative()
  });
  const post = async (path, body) => requestCliJson(
    `${context.host}/api/cli/${context.projectId}/quality/${path}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${context.accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }
  );
  return {
    find: async (requestId) => objectType({ receipt: receipt.nullable() }).parse(
      await requestCliJson(
        `${context.host}/api/cli/${context.projectId}/quality/requests/${requestId}`,
        { headers: { Authorization: `Bearer ${context.accessToken}` } }
      )
    ).receipt,
    estimate: async (translationIds) => objectType({
      credit_units: numberType().int().nonnegative(),
      targets: arrayType(objectType({ translation_id: stringType() })),
      skipped: arrayType(objectType({ reason: stringType() }).passthrough())
    }).parse(
      await post("estimate", { scope: "source_wording", translationIds })
    ),
    submit: async (translationIds, requestId, maxCreditUnits) => receipt.parse(
      await post("runs", {
        scope: "source_wording",
        translationIds,
        requestId,
        maxCreditUnits
      })
    )
  };
}

async function prepareSyncSources(input) {
  let plan = input.plan;
  let allowUnapprovedSources = input.allowUnapprovedSources === true;
  let remainingCreditUnits = input.maxCreditUnits;
  let review;
  let stop = false;
  const missingApproval = plan.blocked.filter(
    (item) => item.reason === "missing_approval"
  );
  const translationIds = [
    ...new Set(
      missingApproval.flatMap(
        (item) => item.sources.map((source) => source.translationId)
      )
    )
  ].sort();
  if (!input.flags.json)
    printTranslationBlockers(plan.blocked, input.flags.full);
  const result = () => ({
    plan,
    allowUnapprovedSources,
    remainingCreditUnits,
    review,
    stop,
    choices: (!review?.run_id || review.status === "complete") && plan.blocked.some((item) => item.reason === "missing_approval") ? sourceApprovalActions() : []
  });
  if (!translationIds.length && !input.sourceReviewRun && !input.sourceReviewRequestId)
    return result();
  let reviewSources = input.reviewSources === true || Boolean(input.sourceReviewRun);
  let requestId = input.sourceReviewRequestId;
  let runId = input.sourceReviewRun;
  let creditUnits = 0;
  try {
    if ((runId || requestId) && input.flags.noInteraction && remainingCreditUnits === void 0) {
      throw new Error(
        "Resume source review with the original --max-credits total limit."
      );
    }
    const api = sourceReviewApi(input);
    if (requestId) {
      const receipt = await api.find(requestId);
      if (receipt) {
        runId = receipt.runId;
        creditUnits = receipt.creditUnits;
        reviewSources = true;
      }
    }
    if (!translationIds.length && !runId) return result();
    let estimate;
    if (!reviewSources && !allowUnapprovedSources) {
      if (input.flags.noInteraction) {
        stop = true;
        return result();
      }
      const choice = await select({
        message: `${missingApproval.length} source(s) need approval. How should sync continue?`,
        choices: [
          { name: "Review sources with AI (recommended)", value: "review" },
          { name: "Skip source approval and translate", value: "skip" },
          { name: "Stop and keep translations blocked", value: "stop" }
        ]
      });
      if (choice === "stop") {
        stop = true;
        return result();
      }
      allowUnapprovedSources = choice === "skip";
      reviewSources = choice === "review";
      if (allowUnapprovedSources) {
        plan = await input.refreshPlan(true);
        return result();
      }
    }
    if (!reviewSources) return result();
    if (!runId) {
      if (input.flags.noInteraction && remainingCreditUnits === void 0) {
        throw new Error(
          "AI source review requires --max-credits covering review and translation together."
        );
      }
      estimate = await api.estimate(translationIds);
      if (!input.flags.json)
        console.info(
          `AI source review: ${estimate.credit_units / 100} credits; ${estimate.targets.length} source(s). Translation uses the remaining budget.`
        );
      if (remainingCreditUnits !== void 0 && estimate.credit_units > remainingCreditUnits) {
        throw new Error(
          `Source review requires ${estimate.credit_units} credit units, exceeding the remaining limit of ${remainingCreditUnits}.`
        );
      }
      if (!input.flags.noInteraction && !await confirm({
        message: `Spend up to ${estimate.credit_units / 100} credits on AI source review?`,
        default: true
      })) {
        stop = true;
        return result();
      }
      requestId ?? (requestId = randomUUID());
      process.stderr.write(
        `Source review request ID: ${requestId}. Reuse --review-sources --source-review-request-id ${requestId} with identical arguments if submission is interrupted.
`
      );
      const receipt = await api.submit(
        translationIds,
        requestId,
        estimate.credit_units
      );
      runId = receipt.runId;
      creditUnits = receipt.creditUnits;
      process.stderr.write(
        `Source review run: ${runId}. Resume this sync with --source-review-run ${runId} and the original --max-credits limit.
`
      );
    }
    if (!input.flags.json)
      console.info(`Waiting for AI source review ${runId}...`);
    const inspected = objectType({
      status: enumType(["complete", "failed", "timeout"]),
      request_id: stringType().uuid(),
      credits: objectType({ charged_units: numberType().int().nonnegative() })
    }).passthrough().parse(await inspectQualityRun(input, runId, true, input.timeout));
    creditUnits = inspected.credits.charged_units;
    if (remainingCreditUnits !== void 0 && creditUnits > remainingCreditUnits) {
      throw new Error(
        `The existing source review charged ${creditUnits} credit units, exceeding the supplied total limit of ${remainingCreditUnits}.`
      );
    }
    remainingCreditUnits = remainingCreditUnits === void 0 ? void 0 : Math.max(0, remainingCreditUnits - creditUnits);
    review = {
      status: inspected.status,
      run_id: runId,
      request_id: inspected.request_id,
      credit_units: creditUnits,
      resume_with: ["--source-review-run", runId],
      next_actions: [
        {
          command: ["babli", "quality", "show", runId, "--wait", "--json"],
          paid: false
        }
      ]
    };
    if (inspected.status !== "complete") {
      stop = true;
      return result();
    }
    plan = await input.refreshPlan(false);
    if (!input.flags.json)
      printTranslationBlockers(plan.blocked, input.flags.full);
    return result();
  } catch (error) {
    stop = true;
    review = {
      status: "failed",
      run_id: runId,
      request_id: requestId,
      credit_units: creditUnits,
      error: serializeCliError(error),
      ...runId ? { resume_with: ["--source-review-run", runId] } : {}
    };
    if (!input.flags.json)
      console.error(`Source review failed: ${review.error?.message}`);
    return result();
  }
}

async function resolveSyncPrimaryLanguage(input) {
  const { sourceLanguages, primaryLanguage } = input;
  if (primaryLanguage !== void 0) {
    if (!sourceLanguages.includes(primaryLanguage))
      throw new CliRequestError({
        code: "invalid_primary_language",
        message: "--primary-language must name a configured source language.",
        details: { source_languages: sourceLanguages }
      });
    return primaryLanguage;
  }
  if (sourceLanguages.length === 1) return unwrap(sourceLanguages[0]);
  if (!sourceLanguages.length || input.noInteraction)
    throw new CliRequestError({
      code: "source_selection_required",
      message: sourceLanguages.length ? "Choose --primary-language before source review or translation." : "Configure a source language before source review or translation.",
      details: { source_languages: sourceLanguages }
    });
  return select({
    message: "Which source language should this sync review and translate from?",
    choices: sourceLanguages.map((language) => ({
      name: language,
      value: language
    }))
  });
}

function translationBlockers(blocked) {
  return blocked.map((item) => ({
    key_id: item.keyId,
    key: item.key,
    namespace: item.namespace,
    missing_languages: item.languages,
    reason: item.reason,
    sources: item.sources.map((source) => ({
      translation_id: source.translationId,
      language: source.language
    }))
  }));
}

async function syncAndTranslate(input) {
  const { host, projectId, accessToken, flags } = input;
  validateSourceApprovalOptions(input);
  const json = flags.json;
  let { syncResult } = input;
  const selectedKeys = input.keys.length > 0 || input.namespaces.length > 0 ? resolveSelectedKeys(
    input.keys,
    syncResult.mergedKeysByKeyByNamespace,
    input.namespaces
  ) : void 0;
  const invalidLanguages = (input.languages ?? []).filter(
    (language) => !input.targetLanguages.includes(language)
  );
  if (invalidLanguages.length > 0) {
    throw new Error(
      `Invalid target language code(s): ${[...new Set(invalidLanguages)].join(", ")}.`
    );
  }
  if (!json) console.info(`
${Bold}  Sync & Translate${Reset}
`);
  let pushResult;
  let pushStatus = "nothing_to_push";
  const keysToRemove = await collectKeysToRemove({
    serverOnlyKeys: syncResult.status.issues.serverOnlyKeys,
    noInteraction: flags.noInteraction,
    prune: input.prune
  });
  const removedKeyIds = new Set(
    keysToRemove.map((key) => getComparisonKey(key))
  );
  const keptServerOnlyKeys = syncResult.status.issues.serverOnlyKeys.filter(
    (key) => !removedKeyIds.has(getComparisonKey(key))
  );
  if (syncResult.status.needPush || keysToRemove.length > 0) {
    if (!json) console.info(`  Pushing...`);
    syncResult = await input.doPush(keysToRemove);
    pushResult = syncResult.pushResult;
    pushStatus = "pushed";
    const created = pushResult?.createdKeyIds.length ?? 0;
    const updated = pushResult?.updatedKeyIds.length ?? 0;
    if (!json) {
      const parts = [];
      if (created > 0)
        parts.push(`${created} new key${created !== 1 ? "s" : ""}`);
      if (updated > 0)
        parts.push(`${updated} updated value${updated !== 1 ? "s" : ""}`);
      const archived = pushResult?.archivedKeyIds?.length ?? 0;
      if (archived > 0)
        parts.push(`${archived} archived key${archived !== 1 ? "s" : ""}`);
      if (parts.length > 0) {
        console.info(`  ${FgGreen}\u2713 ${parts.join(", ")} pushed${Reset}`);
      } else {
        console.info(`  ${FgGreen}\u2713 Push complete${Reset}`);
      }
    }
  }
  const pushedKeyIds = [
    ...pushResult?.createdKeyIds ?? [],
    ...pushResult?.updatedKeyIds ?? []
  ];
  if (pushStatus === "pushed") {
    syncResult = await input.reFetchAndSync();
  }
  let primaryLanguage = input.primaryLanguage;
  const planWork = (allowUnapprovedSources) => computeTranslationPlan({
    mergedKeysByKeyByNamespace: syncResult.mergedKeysByKeyByNamespace,
    targetLanguages: input.targetLanguages,
    strategy: "missing",
    onlyExisting: input.onlyExisting,
    emptyValueString: input.emptyValueString,
    languages: input.languages,
    keys: input.keys,
    namespaces: input.namespaces,
    selectedKeys,
    allowUnapprovedSources,
    primaryLanguage
  });
  const initialPlan = planWork(input.allowUnapprovedSources === true);
  if (initialPlan.work.length || initialPlan.blocked.length || primaryLanguage !== void 0)
    primaryLanguage = await resolveSyncPrimaryLanguage({
      sourceLanguages: input.sourceLanguages,
      primaryLanguage,
      noInteraction: flags.noInteraction
    });
  const preparation = await prepareSyncSources({
    ...input,
    primaryLanguage,
    plan: planWork(input.allowUnapprovedSources === true),
    refreshPlan: async (allowUnapprovedSources) => {
      syncResult = await input.reFetchAndSync();
      return planWork(allowUnapprovedSources);
    }
  });
  const blocked = preparation.plan.blocked;
  const workSet = preparation.stop ? [] : preparation.plan.work;
  const workKeyIds = new Set(workSet.map((w) => w.keyId));
  const workLanguages = [
    ...new Set(workSet.flatMap((item) => item.languages))
  ].sort();
  const workSummary = {
    keys: workSet.length,
    language_pairs: workSet.reduce(
      (total, item) => total + item.languages.length,
      0
    ),
    languages: workLanguages,
    strategy: "missing"
  };
  let translateSummary;
  if (workSet.length > 0) {
    translateSummary = await questionTranslateLoop({
      host,
      projectId,
      accessToken,
      flags,
      workSet,
      questionKeyIds: workKeyIds,
      languages: input.languages,
      model: input.model,
      maxCreditUnits: preparation.remainingCreditUnits,
      allowUnapprovedSources: preparation.allowUnapprovedSources,
      primaryLanguage,
      timeout: input.timeout
    });
  } else if (!json && !blocked.length && !preparation.stop) {
    console.info(`
  No translations needed.`);
  }
  if (!json) reportFormatWarnings(translateSummary?.formatWarningCount);
  syncResult = await input.reFetchAndSync();
  let scores;
  if (workKeyIds.size > 0 && !json) {
    try {
      const reviews = await fetchPendingReviews(host, projectId, accessToken);
      const relevantReviews = reviews.filter((r) => workKeyIds.has(r.keyId));
      if (relevantReviews.length > 0) {
        scores = buildScoreMap(relevantReviews);
      }
    } catch {
    }
  }
  const pullToPull = syncResult.status.toPull;
  const pullKeysCount = pullToPull.missingKeys.length;
  const pullTranslationsCount = Object.values(
    pullToPull.missingTranslations
  ).reduce((sum, keys) => sum + keys.length, 0);
  let pullStatus = "nothing_to_pull";
  if (syncResult.status.needPull) {
    if (!flags.noInteraction) {
      pullStatus = "pulled";
      await pullWithTierPicker({
        flags,
        syncResult,
        pushedKeyIds,
        doPull: input.doPull,
        hasS2tContext: true,
        scores
      });
    } else {
      const pullOptions = automaticPullOptions(
        syncResult,
        keptServerOnlyKeys,
        input.onlyExisting
      );
      if (pullOptions !== "skip") {
        pullStatus = "pulled";
        if (!json) console.info(`
  Pulling...`);
        await input.doPull(pullOptions);
        if (!json) console.info(`  ${FgGreen}\u2713 Translations pulled${Reset}`);
      }
    }
  } else if (!json) {
    console.info(`
  ${FgGreen}\u2713 Nothing new to pull.${Reset}`);
  }
  const followUp = await readTranslationFollowUp(
    input,
    translateSummary?.jobId ? { jobId: translateSummary.jobId } : getSyncQuestionScope({ ...input, syncResult, selectedKeys }),
    translateSummary?.status === "timeout"
  );
  if (!json) printTranslationFollowUp(followUp);
  const overallStatus = preparation.review?.status === "failed" || translateSummary?.status === "failed" ? "failed" : preparation.review?.status === "timeout" || translateSummary?.status === "timeout" ? "timeout" : blocked.length || preparation.stop ? translateSummary ? "partial" : "blocked" : "complete";
  if (json) {
    console.info(
      JSON.stringify(
        {
          version: 1,
          command: "sync-and-translate",
          follow_up: followUp,
          status: overallStatus,
          blocked: translationBlockers(blocked),
          source_approval_choices: preparation.choices,
          job_id: translateSummary?.jobId,
          phases: {
            source_review: preparation.review,
            push: {
              status: pushStatus,
              counts: {
                new_keys: pushResult?.createdKeyIds.length ?? 0,
                updated_keys: pushResult?.updatedKeyIds.length ?? 0,
                archived_keys: pushResult?.archivedKeyIds?.length ?? 0
              }
            },
            translate: {
              status: translateSummary?.status ?? "skipped",
              summary: workSummary,
              counts: {
                total: translateSummary?.total ?? 0,
                finished: translateSummary?.finished ?? 0,
                failed: translateSummary?.failed ?? 0
              },
              failures: translateSummary?.failures ?? [],
              format_warning_count: translateSummary?.formatWarningCount ?? 0,
              error: translateSummary?.error,
              process_counts: {
                total: translateSummary?.total ?? 0,
                finished: translateSummary?.finished ?? 0,
                failed: translateSummary?.failed ?? 0
              },
              billing: {
                billable_processes: translateSummary?.billableProcesses ?? 0
              },
              credits_charged: translateSummary ? {
                units: translateSummary.creditsCharged.total,
                monthly_units: translateSummary.creditsCharged.monthly,
                persistent_units: translateSummary.creditsCharged.persistent,
                unit_scale: 100,
                display: translateSummary.creditsCharged.total / 100
              } : void 0
            },
            pull: {
              status: pullStatus,
              counts: {
                keys: pullKeysCount,
                translations: pullTranslationsCount
              }
            }
          }
        },
        null,
        2
      )
    );
    return overallStatus === "complete" ? 0 : 2;
  }
  if (translateSummary?.status === "failed" || translateSummary?.status === "timeout") {
    const message = translateSummary.status === "timeout" ? "Translation is still running; completed results were pulled." : "Translation could not be started or finished; available results were pulled.";
    console.info(`
${FgYellow}${Bold}  ${message}${Reset}
`);
  } else if (overallStatus !== "complete") {
    console.info(
      `
Sync ${overallStatus}: ${blocked.length} key(s) remain blocked.`
    );
    if (preparation.review?.run_id && preparation.review.status !== "complete") {
      console.info(
        `Inspect the source review with babli quality show ${preparation.review.run_id} --wait. Resume this scoped sync with --source-review-run ${preparation.review.run_id} and the original total credit cap.`
      );
    } else if (preparation.choices.length) {
      console.info(
        "Choose --review-sources (recommended) with --max-credits, or --allow-unapproved-sources to skip approval."
      );
    }
  } else {
    console.info(
      `
${FgGreen}${Bold}  Done \u2014 your changes are synced.${Reset}
`
    );
  }
  return overallStatus === "complete" ? 0 : 2;
}
function buildScoreMap(reviews) {
  const map = /* @__PURE__ */ new Map();
  for (const r of reviews) {
    map.set(`${r.keyId}:${r.languageCode}`, r.score);
  }
  return map;
}
async function questionTranslateLoop(input) {
  const { host, projectId, accessToken, flags, workSet, questionKeyIds } = input;
  let iteration = 0;
  let summary;
  let remainingCreditUnits = input.maxCreditUnits;
  let billableProcesses = 0;
  const creditsCharged = { total: 0, monthly: 0, persistent: 0 };
  while (true) {
    iteration++;
    const label = iteration === 1 ? "Checking for questions" : "Checking for new questions";
    if (!flags.json) {
      process.stdout.write(`
  ${Dim}${label}...${Reset}`);
    }
    const questions = filterQuestionsForKeys(
      await fetchQuestions(host, projectId, accessToken),
      questionKeyIds,
      input.languages
    );
    if (questions.length > 0) {
      if (!flags.json) {
        process.stdout.write(` ${questions.length} found.
`);
      }
      if (!flags.noInteraction) {
        await questionsCommand({
          host,
          projectId,
          accessToken,
          flags,
          questions
        });
      }
    } else {
      if (!flags.json) {
        process.stdout.write(` none.
`);
      }
    }
    const keysToTranslate = workSet;
    if (keysToTranslate.length === 0) break;
    if (!flags.json) {
      console.info(
        `
  ${Bold}Translating ${workSet.length} key${workSet.length !== 1 ? "s" : ""}...${Reset}`
      );
    }
    let response;
    try {
      const apiWork = keysToTranslate.map(({ keyId, languages }) => ({
        keyId,
        languages
      }));
      const quality = {
        ...input.allowUnapprovedSources ? { allowUnapprovedSources: true } : {},
        ...input.primaryLanguage ? { primaryLanguage: input.primaryLanguage } : {}
      };
      response = Object.keys(quality).length ? await requestTranslation(
        host,
        projectId,
        accessToken,
        apiWork,
        input.model,
        remainingCreditUnits,
        quality
      ) : remainingCreditUnits === void 0 ? await requestTranslation(
        host,
        projectId,
        accessToken,
        apiWork,
        input.model
      ) : await requestTranslation(
        host,
        projectId,
        accessToken,
        apiWork,
        input.model,
        remainingCreditUnits
      );
    } catch (error) {
      return {
        status: "failed",
        total: summary?.total ?? 0,
        finished: summary?.finished ?? 0,
        failed: summary?.failed ?? 0,
        failures: summary?.failures ?? [],
        formatWarningCount: summary?.formatWarningCount ?? 0,
        error: serializeCliError(error),
        billableProcesses,
        creditsCharged
      };
    }
    billableProcesses += response.numberOfBillableProcesses ?? 0;
    if (response.creditsCharged) {
      creditsCharged.total += response.creditsCharged.total;
      creditsCharged.monthly += response.creditsCharged.monthly;
      creditsCharged.persistent += response.creditsCharged.persistent;
      if (remainingCreditUnits !== void 0) {
        remainingCreditUnits -= response.creditsCharged.total;
      }
    }
    const finalStatus = await pollTranslationJob(
      host,
      projectId,
      accessToken,
      response.jobId,
      input.timeout,
      flags
    );
    summary = {
      jobId: response.jobId,
      status: finalStatus.status,
      total: finalStatus.total,
      finished: finalStatus.finished,
      failed: finalStatus.failed,
      failures: finalStatus.failures,
      formatWarningCount: (summary?.formatWarningCount ?? 0) + (finalStatus.formatWarningCount ?? 0),
      billableProcesses,
      creditsCharged
    };
    if (finalStatus.status === "complete") {
      if (!flags.json) {
        console.info(
          `  ${FgGreen}\u2713 ${finalStatus.finished} translation${finalStatus.finished !== 1 ? "s" : ""} completed${Reset}`
        );
      }
    } else if (finalStatus.status === "failed") {
      if (!flags.json) {
        console.info(
          `  ${FgYellow}Translation finished with failures: ${finalStatus.failed}/${finalStatus.total} failed.${Reset}`
        );
      }
      for (const failure of finalStatus.failures) {
        if (!flags.json) {
          console.info(`  ${failure.process_id}: ${failure.message}`);
        }
      }
      break;
    } else {
      if (!flags.json) {
        console.info(
          `  ${FgYellow}Translation timed out. The job is still running. Run \`babli job ${response.jobId} --wait\` to keep waiting.${Reset}`
        );
      }
      break;
    }
    if (flags.noInteraction) break;
    if (iteration >= 3) break;
    const newQuestions = filterQuestionsForKeys(
      await fetchQuestions(host, projectId, accessToken),
      questionKeyIds,
      input.languages
    );
    if (newQuestions.length === 0) break;
    if (!flags.json) {
      console.info(
        `
  ${FgYellow}${newQuestions.length} new question${newQuestions.length !== 1 ? "s" : ""} found after translation.${Reset}`
      );
    }
  }
  return summary;
}
function filterQuestionsForKeys(questions, keyIds, languages) {
  const languageSet = languages ? new Set(languages) : void 0;
  return questions.filter(
    (question) => keyIds.has(question.keyId) && (!languageSet || languageSet.has(question.languageCode))
  );
}
function automaticPullOptions(syncResult, keptServerOnlyKeys, onlyExisting) {
  const fullPull = onlyExisting ? { onlyExisting: true } : void 0;
  if (keptServerOnlyKeys.length === 0 || onlyExisting || syncResult.status.languages.serverOnly.length > 0) {
    return fullPull;
  }
  const kept = new Set(keptServerOnlyKeys.map((key) => getComparisonKey(key)));
  const other = /* @__PURE__ */ new Set();
  const consider = (key) => {
    const id = getComparisonKey(key);
    if (!kept.has(id)) other.add(id);
  };
  for (const key of syncResult.status.toPull.missingKeys) consider(key);
  for (const key of Object.values(syncResult.comparison.missingKeysOnLocal)) {
    consider(key);
  }
  for (const keys of Object.values(
    syncResult.comparison.missingTranslationsOnLocalPerLanguage
  )) {
    for (const key of keys) consider(key);
  }
  const statusTranslationCount = Object.values(
    syncResult.status.toPull.missingTranslations
  ).reduce((sum, names) => sum + names.length, 0);
  const listedTranslations = Object.keys(syncResult.comparison.missingTranslationsOnLocalPerLanguage).length > 0;
  if (statusTranslationCount > 0 && !listedTranslations) return fullPull;
  if (other.size === 0) return "skip";
  return { selectedKeys: other };
}
async function pullWithTierPicker(input) {
  const { flags, pushedKeyIds, doPull, hasS2tContext, scores } = input;
  const comparison = input.syncResult.comparison;
  const uniquePullKeys = deduplicatePullKeys(comparison);
  function pushedKeysAsComparisonKeys() {
    const pushedIdSet = new Set(pushedKeyIds);
    return new Set(
      uniquePullKeys.filter((k) => k.server && pushedIdSet.has(k.server.id)).map((k) => getComparisonKey(k))
    );
  }
  if (flags.noInteraction) {
    if (!flags.json)
      console.info(`
  Pulling translations for pushed keys...`);
    await doPull({ selectedKeys: pushedKeysAsComparisonKeys() });
    if (!flags.json) console.info(`  ${FgGreen}\u2713 Translations pulled${Reset}`);
    return;
  }
  if (uniquePullKeys.length > 0) {
    const termWidth = process.stdout.columns ?? 80;
    console.info(`
  ${Bold}Keys to pull:${Reset}
`);
    const { text, hiddenCount } = renderKeyCards(uniquePullKeys, termWidth, {
      scores
    });
    console.info(text);
    if (hiddenCount > 0) {
      console.info(`
  ${Dim}... ${hiddenCount} more keys${Reset}`);
    }
  }
  console.info("");
  const choices = [];
  if (hasS2tContext && pushedKeyIds.length > 0) {
    choices.push({
      value: "my-keys",
      name: `Pull my translations only (${pushedKeyIds.length} just translated)`
    });
  }
  const newCount = input.syncResult.status.toPull.missingKeys.length;
  if (newCount > 0) {
    const changedCount = new Set(
      Object.values(input.syncResult.status.toPull.missingTranslations).flat()
    ).size;
    choices.push({
      value: "only-existing",
      name: `Pull only updates to existing keys (${changedCount} changed, skip ${newCount} new)`
    });
  }
  choices.push({
    value: "all",
    name: "Pull all translations"
  });
  choices.push({ value: "skip", name: "Skip pull" });
  const tier = await select({
    message: "What to pull?",
    choices
  });
  if (tier === "skip") return;
  console.info(`
  Pulling...`);
  if (tier === "my-keys") {
    await doPull({ selectedKeys: pushedKeysAsComparisonKeys() });
  } else if (tier === "only-existing") {
    await doPull({ onlyExisting: true });
  } else {
    await doPull();
  }
  console.info(`  ${FgGreen}\u2713 Translations pulled${Reset}`);
}
function deduplicatePullKeys(comparison) {
  const pullKeys = [
    ...Object.values(comparison.missingKeysOnLocal),
    ...Object.values(comparison.missingTranslationsOnLocalPerLanguage).flat()
  ];
  const seen = /* @__PURE__ */ new Set();
  return pullKeys.filter((k) => {
    const ck = getComparisonKey(k);
    if (seen.has(ck)) return false;
    seen.add(ck);
    return true;
  });
}
async function pullFromDashboard(input) {
  await pullWithTierPicker({
    ...input,
    pushedKeyIds: [],
    hasS2tContext: false
  });
}

function emitJson(output) {
  console.info(JSON.stringify(output, null, 2));
}
async function translateCommand(input) {
  try {
    await getCliProject(input.host, input.projectId, input.accessToken);
    if (input.strategy === "replace" && !input.keys?.length && !input.keyIds?.length && !input.namespaces?.length)
      throw new Error(
        "Replacement requires --key, --key-id, or --namespace to name the wording to replace."
      );
  } catch (error) {
    return reportFailure(input, void 0, error);
  }
  let work;
  let blocked;
  try {
    validateLanguages(input);
    ({ work, blocked } = computeWork(input));
  } catch (error) {
    return reportFailure(input, void 0, error);
  }
  const summary = summarize(work, input.strategy);
  const blockedOutput = blocked.length ? translationBlockers(blocked) : void 0;
  if (!input.flags.json) printTranslationBlockers(blocked, input.flags.full);
  if (work.length === 0) {
    const followUp2 = input.dryRun || input.estimate ? void 0 : await readTranslationFollowUp(input, getSyncQuestionScope(input));
    if (followUp2 && !input.flags.json) printTranslationFollowUp(followUp2);
    if (input.flags.json) {
      emitJson({
        version: 1,
        command: "translate",
        status: blocked.length ? "blocked" : "skipped",
        blocked: blockedOutput,
        follow_up: followUp2,
        summary
      });
    } else if (!blocked.length) {
      console.info(`${FgGreen}No missing translations to process.${Reset}`);
    }
    return blocked.length && !input.dryRun && !input.estimate ? 2 : 0;
  }
  if (input.dryRun) {
    if (input.flags.json) {
      emitJson({
        version: 1,
        command: "translate",
        status: "dry_run",
        blocked: blockedOutput,
        summary,
        work_items: serializeWorkItems(work)
      });
    } else {
      printDryRun(work, summary, input.flags.full);
    }
    return 0;
  }
  if (input.estimate) {
    return runEstimate(input, work, summary, blocked);
  }
  if (!input.flags.json) {
    console.info(
      `
${Bold}Translating ${summary.keys} key(s), ${summary.language_pairs} language pair(s)...${Reset}`
    );
  }
  let response;
  try {
    const apiWork = work.map(({ keyId, languages }) => ({ keyId, languages }));
    const quality = translationQuality(input);
    response = input.maxCreditUnits === void 0 ? quality ? await requestTranslation(
      input.host,
      input.projectId,
      input.accessToken,
      apiWork,
      input.model,
      void 0,
      quality
    ) : await requestTranslation(
      input.host,
      input.projectId,
      input.accessToken,
      apiWork,
      input.model
    ) : quality ? await requestTranslation(
      input.host,
      input.projectId,
      input.accessToken,
      apiWork,
      input.model,
      input.maxCreditUnits,
      quality
    ) : await requestTranslation(
      input.host,
      input.projectId,
      input.accessToken,
      apiWork,
      input.model,
      input.maxCreditUnits
    );
  } catch (err) {
    return reportFailure(input, void 0, err);
  }
  const shouldWait = input.wait || !input.flags.noInteraction;
  if (!shouldWait) {
    if (input.flags.json) {
      emitJson({
        version: 1,
        command: "translate",
        status: "started",
        blocked: blockedOutput,
        follow_up: await readTranslationFollowUp(
          input,
          { jobId: response.jobId },
          true
        ),
        job_id: response.jobId,
        summary,
        billing: response.numberOfBillableProcesses === void 0 ? void 0 : { billable_processes: response.numberOfBillableProcesses },
        credits_charged: serializeChargedCredits(response.creditsCharged)
      });
    } else {
      console.info(
        `${Dim}Job started: ${response.jobId} (${response.numberOfProcesses} processes)${Reset}`
      );
      console.info(
        `Run ${Bold}babli job ${response.jobId} --wait${Reset} to wait for completion.`
      );
    }
    return blocked.length ? 2 : 0;
  }
  if (input.flags.json) {
    console.error(`Job started: ${response.jobId}`);
  } else {
    console.info(
      `${Dim}Job started: ${response.jobId} (${response.numberOfProcesses} processes)${Reset}`
    );
  }
  let finalStatus;
  try {
    finalStatus = await pollTranslationJob(
      input.host,
      input.projectId,
      input.accessToken,
      response.jobId,
      input.timeout,
      input.flags
    );
  } catch (err) {
    return reportFailure(input, response.jobId, err);
  }
  const followUp = await readTranslationFollowUp(
    input,
    { jobId: response.jobId },
    finalStatus.status === "timeout"
  );
  if (!input.flags.json) printTranslationFollowUp(followUp);
  if (input.flags.json) {
    emitJson({
      version: 1,
      command: "translate",
      follow_up: followUp,
      status: finalStatus.status === "complete" && blocked.length ? "partial" : finalStatus.status,
      blocked: blockedOutput,
      job_id: response.jobId,
      counts: {
        total: finalStatus.total,
        finished: finalStatus.finished,
        failed: finalStatus.failed
      },
      process_counts: {
        total: finalStatus.total,
        finished: finalStatus.finished,
        failed: finalStatus.failed
      },
      summary,
      billing: response.numberOfBillableProcesses === void 0 ? void 0 : { billable_processes: response.numberOfBillableProcesses },
      ...serializeTranslationJobReport({
        ...finalStatus,
        creditsCharged: finalStatus.creditsCharged ?? response.creditsCharged
      }),
      failures: finalStatus.failures.length > 0 ? finalStatus.failures : void 0,
      format_warning_count: finalStatus.formatWarningCount ?? 0
    });
  } else if (finalStatus.status === "complete") {
    console.info(
      `${FgGreen}Translation ${blocked.length ? "partially complete" : "complete"}: ${finalStatus.finished}/${finalStatus.total} processes finished; ${blocked.length} key(s) blocked.${Reset}`
    );
  } else if (finalStatus.status === "failed") {
    console.info(
      `${FgYellow}Translation finished with failures: ${finalStatus.failed}/${finalStatus.total} failed.${Reset}`
    );
    for (const failure of finalStatus.failures) {
      console.info(`  ${failure.process_id}: ${failure.message}`);
    }
  } else {
    console.info(
      `${FgYellow}Translation timed out after ${input.timeout}s. Job continues on server.${Reset}`
    );
    console.info(
      `Run ${Bold}babli job ${response.jobId} --wait${Reset} to keep waiting.`
    );
  }
  if (!input.flags.json) {
    printTranslationJobReport(finalStatus);
    reportFormatWarnings(finalStatus.formatWarningCount);
  }
  return blocked.length || finalStatus.status === "failed" || finalStatus.status === "timeout" ? 2 : 0;
}
async function runEstimate(input, work, summary, blocked) {
  let estimate;
  try {
    const keys = work.map(({ keyId, languages }) => ({ keyId, languages }));
    const quality = translationQuality(input);
    estimate = quality ? await estimateTranslation(
      input.host,
      input.projectId,
      input.accessToken,
      keys,
      input.model,
      quality
    ) : await estimateTranslation(
      input.host,
      input.projectId,
      input.accessToken,
      keys,
      input.model
    );
  } catch (err) {
    return reportFailure(input, void 0, err);
  }
  return printTranslationEstimate({
    flags: input.flags,
    work,
    summary,
    estimate,
    blocked
  });
}
function translationQuality(input) {
  if (!input.primaryLanguage && !input.referenceMode && !input.allowUnapprovedSources && input.strategy !== "replace")
    return void 0;
  return {
    primaryLanguage: input.primaryLanguage,
    referenceMode: input.referenceMode,
    ...input.allowUnapprovedSources ? { allowUnapprovedSources: true } : {},
    ...input.strategy === "replace" ? { replaceExisting: true } : {}
  };
}
function reportFailure(input, jobId, err) {
  if (input.flags.json) {
    emitJson({
      version: 1,
      command: "translate",
      status: "failed",
      job_id: jobId,
      counts: { total: 0, finished: 0, failed: 0 },
      error: serializeCliError(err)
    });
  } else {
    const message = serializeCliError(err).message;
    console.error(`${FgRed}Translation failed: ${message}${Reset}`);
  }
  return 2;
}
function printDryRun(work, summary, full) {
  console.info(
    `
${Bold}Dry run \u2014 would translate ${summary.keys} key(s), ${summary.language_pairs} language pair(s).${Reset}`
  );
  console.info(
    `${Dim}Languages: ${summary.languages.join(", ")} \xB7 strategy: ${summary.strategy}${Reset}`
  );
  const limit = full ? work.length : 10;
  for (const item of work.slice(0, limit)) {
    const label = item.namespace ? `${item.namespace}:${item.key}` : item.key;
    console.info(`  ${label}: ${item.languages.join(", ")}`);
  }
  if (work.length > limit) {
    console.info(
      `  ${Dim}... and ${work.length - limit} more. Run with --full for the complete list.${Reset}`
    );
  }
}
function validateLanguages(input) {
  if (!input.languages) return;
  const allowed = new Set(input.targetLanguages);
  const unknown = input.languages.filter((lang) => !allowed.has(lang));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown language code(s): ${unknown.join(", ")}. Project target languages: ${input.targetLanguages.join(", ")}.`
    );
  }
}
function computeWork(input) {
  if (input.keyIds && input.keyIds.length > 0) {
    const languages = input.languages ?? input.targetLanguages;
    if (languages.length === 0) return { work: [], blocked: [] };
    const keysById = /* @__PURE__ */ new Map();
    for (const keysInNamespace of Object.values(
      input.syncResult.mergedKeysByKeyByNamespace
    )) {
      for (const key of Object.values(keysInNamespace)) {
        if (!key.server || !input.keyIds.includes(key.server.id)) continue;
        keysById.set(key.server.id, {
          keyId: key.server.id,
          key: key.key,
          namespace: key.server.namespace,
          languages
        });
      }
    }
    const invalidIds = input.keyIds.filter((keyId) => !keysById.has(keyId));
    if (invalidIds.length > 0) {
      throw new Error(`Invalid key id(s): ${invalidIds.join(", ")}.`);
    }
    const selectedKeys = new Set([...keysById.values()].map(getComparisonKey));
    return computeTranslationPlan({
      ...input,
      mergedKeysByKeyByNamespace: input.syncResult.mergedKeysByKeyByNamespace,
      selectedKeys,
      onlyExisting: false,
      strategy: "replace"
    });
  }
  return computeTranslationPlan({
    mergedKeysByKeyByNamespace: input.syncResult.mergedKeysByKeyByNamespace,
    allowUnapprovedSources: input.allowUnapprovedSources,
    primaryLanguage: input.primaryLanguage,
    targetLanguages: input.targetLanguages,
    strategy: input.strategy,
    onlyExisting: input.onlyExisting,
    emptyValueString: input.emptyValueString,
    languages: input.languages,
    keys: input.keys,
    namespaces: input.namespaces
  });
}

function validateKeyRenameOptions(options) {
  if (options.file !== void 0) {
    if (!options.file.trim()) throw new Error("Provide a nonblank --file path.");
    if ([options.key, options.keyId, options.namespace, options.to].some((value) => value !== void 0)) {
      throw new Error("Use --file separately from single-key lookup and destination flags.");
    }
    return;
  }
  if (options.dryRun) throw new Error("--dry-run requires --file.");
  if (options.allowUnpushed) throw new Error("--allow-unpushed requires --file.");
  if (!options.to) throw new Error("Provide --to or --file.");
  if (options.keyId !== void 0 === (options.key !== void 0)) throw new Error("Provide exactly one of --key-id or --key.");
}

function validateKeyUpdateOptions(options) {
  if (options.file !== void 0) {
    if (!options.file.trim())
      throw new Error("Provide a nonblank --file path.");
    const singleKeyFlags = [
      options.keyId,
      options.key,
      options.namespace,
      options.newNamespace,
      options.source,
      options.description
    ];
    if (singleKeyFlags.some((value) => value !== void 0)) {
      throw new Error(
        "Use --file separately from single-key lookup and update flags."
      );
    }
  } else if (options.dryRun) {
    throw new Error("--dry-run requires --file.");
  }
}

async function withMutedInfo(mute, operation) {
  if (!mute) return operation();
  const originalInfo = console.info;
  console.info = () => {
  };
  try {
    return await operation();
  } finally {
    console.info = originalInfo;
  }
}

const packageJson = JSON.parse(
  fsSync.readFileSync(new URL("../package.json", import.meta.url), "utf8")
);
const buildInfo = readBuildInfo();
const program = new Command();
let activeCommand = program;
program.hook("preAction", (_thisCommand, actionCommand) => {
  activeCommand = actionCommand;
});
const rootHelpText = `Babli.ai translation management CLI.

Run without arguments in a terminal for the interactive workflow (or use \`babli interactive\`).

Usage:
  babli [options] [command]

Options:
  --json             Output one stable JSON object
  --no-interaction   Skip prompts and use safe defaults
  --full             Show untruncated output
  -V, --version      Show version
  -h, --help         Show help

Commands:
  init                         Initialize a new Babli project
  login                        Login to Babli.ai
  logout                       Logout from Babli.ai
  interactive | i              Interactive workflow (dashboard and menu)

  status                       Show local/remote sync status
  push                         Push local keys and translations
  pull                         Pull translations to local files
  sync-and-translate           Push, translate, and pull results

  translate                    Request AI translations for missing translations
  translate --key-id <id>      Request AI translations for one remote key
  job list                     List recent translation jobs
  job <jobId>                  Check status, add --processes to list batches

  quality check|show|decide|retry  Review translations through your coding agent
  agent prepare|download|validate|import|status  Translate and review using your own agent
  questions                    Show and answer translation questions

  key list                     List remote keys
  key get                      Get one remote key
  key export                   Export compact key context
  key add                      Add a remote key
  key update                   Update key metadata/source text
  key rename                   Rename keys, namespaces, and sources
  key archive                  Archive a remote key
  key unarchive                Unarchive a remote key

  translation upsert           Create or update a translation

  project list|create          List or create projects
  project get                  Show remote project metadata
  project update               Update remote project metadata
  organization list|get|update  Manage organizations and shared instructions
  glossary                     Manage project and organization glossary terms

${agentTranslationGuidance}

Examples:
  babli status
  babli push --no-interaction
  babli pull
  babli translate --languages cs,de
  babli translate --key-id key_123 --languages cs,de
  babli key list --json
  babli key archive --key-id key_123
  babli translation upsert --key-id key_123 --language cs --value "Ahoj"
  babli project update --instructions-file ./babli-instructions.md

Run \`babli <command> --help\` for command-specific options and examples.
`;
program.configureOutput({
  writeErr: (str) => {
    if (!getGlobalFlags().json) {
      process.stderr.write(str);
    }
  }
});
program.configureHelp({
  formatHelp: (command, helper) => {
    if (command === program) {
      return rootHelpText;
    }
    return Help.prototype.formatHelp.call(helper, command, helper);
  }
});
program.option("--json", "Output results as JSON (stable schema for agents/CI)").option("--no-interaction", "Skip all prompts, use safe defaults").option("--full", "Show all items without truncation");
program.command("interactive").alias("i").description("Interactive workflow (dashboard and menu)").action(async () => {
  await run({ action: "workflow" });
});
program.command("login").description("Login to Babli.ai").action(async () => {
  await run({ action: "login" });
});
program.command("logout").description("Logout from Babli.ai").action(async () => {
  await run({ action: "logout" });
});
program.command("push").description("Push local keys and translations to server").option(
  "--prune",
  "Archive server keys absent from local translation files in the selected scope"
).option("--dry-run", "Preview changes without writing to the server").option(
  "--allow-empty-prune",
  "Allow archiving when no configured local translation files are found"
).addHelpText("after", `
${agentTranslationGuidance}
`).option(
  "--resolve <strategy>",
  "Resolve push conflicts non-interactively: local | server"
).option(
  "--key <pattern>",
  'Only push keys matching this glob (repeatable; quote it; "namespace:key" or a glob like "auth:*")',
  collectOption,
  []
).option(
  "--namespace <pattern>",
  'Only push keys in namespaces matching this glob (repeatable; quote it; "*" matches all incl. the default namespace, "" matches only the default)',
  collectOption,
  []
).addHelpText(
  "after",
  '\nExamples:\n  babli push                          # interactive, confirm each step\n  babli push --resolve local           # overwrite server for all conflicts\n  babli push --prune --dry-run --json   # preview uploads and archives\n  babli push --prune --no-interaction  # upload and archive server-only keys\n  babli push --no-interaction          # push all, no prompts\n  babli push --json --no-interaction   # for CI/agents\n  babli push --key "auth:*"            # only push keys in the auth namespace\n  babli push --namespace checkout      # only push the checkout namespace\n  babli push --key "auth:*" --dry-run --json  # preview the scoped plan\n\n--key and --namespace combine with AND (a key must match both).'
).action(
  async (options) => {
    await run({
      action: "push",
      prune: options.prune === true,
      allowEmptyPrune: options.allowEmptyPrune === true,
      dryRun: options.dryRun === true,
      keys: options.key,
      namespaces: options.namespace
    });
  }
);
program.command("pull").description("Pull translations from server to local files").option(
  "--only-existing",
  "Only pull updates to keys that already exist locally"
).option(
  "--keep-local-only",
  "Keep local keys that are not on the server instead of removing them"
).option(
  "--key <pattern>",
  'Only pull keys matching this glob (repeatable; quote it; "namespace:key" or a glob like "auth:*")',
  collectOption,
  []
).option(
  "--namespace <pattern>",
  'Only pull keys in namespaces matching this glob (repeatable; quote it; "*" matches all incl. the default namespace, "" matches only the default)',
  collectOption,
  []
).addHelpText(
  "after",
  `
Examples:
  babli pull                       # pull all translations
  babli pull --only-existing       # skip new keys, update existing only
  babli pull --keep-local-only     # keep keys that exist only locally
  babli pull --key hello --key bye # only pull these keys
  babli pull --key auth:login      # pull a key in the 'auth' namespace
  babli pull --key "user.profile.*" # pull keys under a prefix
  babli pull --namespace checkout  # pull the whole checkout namespace
--key and --namespace combine with AND (a key must match both).`
).action(
  async (options) => {
    await run({
      action: "pull",
      options: {
        onlyExisting: options.onlyExisting,
        keepLocalOnly: options.keepLocalOnly === true,
        keys: options.key,
        namespaces: options.namespace
      }
    });
  }
);
program.command("status").description("Show sync status between local files and server").option(
  "--key <pattern>",
  'Only inspect keys matching this glob (repeatable; quote it; "namespace:key")',
  collectOption,
  []
).option(
  "--namespace <pattern>",
  "Only inspect keys in namespaces matching this glob (repeatable)",
  collectOption,
  []
).addHelpText(
  "after",
  'Examples:\n  babli status                                      # file sync and translation coverage\n  babli status --full                               # show all items\n  babli status --json                               # JSON output for agents\n  babli status --namespace speech --key "mosquito.*" # scoped status'
).action(async (options) => {
  await run({
    action: "status",
    keys: options.key,
    namespaces: options.namespace
  });
});
program.command("translate").description("Trigger AI translation for missing translations").addHelpText("after", `
${agentTranslationGuidance}
`).option(
  "--strategy <strategy>",
  "Which values to generate: missing, not-approved (neither AI nor human approved), or replace",
  "missing"
).option(
  "--languages <codes>",
  "Only translate these languages (comma-separated)"
).option(
  "--only-existing",
  "Only translate keys that exist in your local files"
).option(
  "--key <pattern>",
  'Only translate keys matching this glob (repeatable; quote it; "namespace:key" or a glob like "auth:*")',
  collectOption,
  []
).option(
  "--namespace <pattern>",
  'Only translate keys in namespaces matching this glob (repeatable; quote it; "*" matches all incl. the default namespace, "" matches only the default)',
  collectOption,
  []
).option(
  "--key-id <id>",
  "Translate this key id directly, bypassing local sync status (repeatable)",
  collectOption,
  []
).option("--key-ids <ids>", "Translate these key ids (comma-separated)").option(
  "--model <model>",
  "Translation model: production | preview",
  "production"
).option(
  "--dry-run",
  "Print the work-set without spending credits or starting a job"
).option(
  "--estimate",
  "Print the real credit cost without spending or starting a job"
).option(
  "--max-credits <amount>",
  "Refuse to dispatch if the exact cost exceeds this credit amount"
).option(
  "--wait",
  "Block and poll until the job finishes (non-interactive mode returns the job id immediately by default)"
).option("--timeout <seconds>", "Max wait time when polling", "300").option(
  "--allow-unapproved-sources",
  "Translate sources without a current AI pass or human approval"
).option(
  "--primary-language <code>",
  "Primary source language when the project has more than one source"
).option(
  "--reference-mode <mode>",
  "Supporting references to use: either (default), ai, or human"
).addHelpText(
  "after",
  '\nExamples:\n  babli translate                    # translate all missing, interactive\n  babli translate --languages cs,de  # only Czech and German\n  babli translate --strategy missing       # generate values that are absent\n  babli translate --only-existing    # skip keys not in local files\n  babli translate --key "auth:*"     # only translate the auth namespace\n  babli translate --namespace checkout  # only translate the checkout namespace\n  babli translate --key-ids key_1,key_2 --no-interaction\n  babli translate --dry-run --json   # complete work-set, no spend\n  babli translate --namespace speech --estimate --json\n  babli translate --namespace speech --max-credits 7.00 --wait --json\n  babli translate --json --no-interaction  # dispatch and return a job id\n\nInspect follow_up after completion: answer questions from evidence, ask the user about unknown product facts, and report anything unresolved.\nOn timeout, run `babli job <job_id> --wait`; do not dispatch translate again.\n--key and --namespace combine with AND (a key must match both).'
).action(
  async (options) => {
    const timeout = parseInt(options.timeout, 10);
    if (Number.isNaN(timeout) || timeout <= 0) {
      throw new Error(`Invalid --timeout value: "${options.timeout}"`);
    }
    if (options.dryRun && options.estimate) {
      throw new Error("Use either --dry-run or --estimate, not both.");
    }
    if (options.strategy !== "missing" && options.strategy !== "not-approved" && options.strategy !== "replace") {
      throw new Error(
        `Invalid --strategy value: "${options.strategy}". Use "missing", "replace", or "not-approved".`
      );
    }
    if (options.model !== "production" && options.model !== "preview") {
      throw new Error(
        `Invalid --model value: "${options.model}". Use "production" or "preview".`
      );
    }
    const referenceMode = options.referenceMode === void 0 ? void 0 : options.referenceMode === "either" || options.referenceMode === "ai" || options.referenceMode === "human" ? options.referenceMode : null;
    if (referenceMode === null) {
      throw new Error(
        `Invalid --reference-mode value: "${options.referenceMode}". Use "either", "ai", or "human".`
      );
    }
    const keyIds = [
      ...options.keyId,
      ...options.keyIds ? options.keyIds.split(",").map((id) => id.trim()).filter(Boolean) : []
    ];
    if ((options.key.length > 0 || options.namespace.length > 0) && keyIds.length > 0) {
      throw new Error(
        "Use either --key/--namespace or --key-id/--key-ids, not both."
      );
    }
    await run({
      action: "translate",
      options: {
        strategy: options.strategy,
        languages: options.languages?.split(",").map((l) => l.trim()),
        onlyExisting: options.onlyExisting === true,
        keys: options.key,
        namespaces: options.namespace,
        keyIds,
        model: options.model,
        dryRun: options.dryRun === true,
        estimate: options.estimate === true,
        maxCreditUnits: options.maxCredits === void 0 ? void 0 : parseCreditUnits(options.maxCredits),
        timeout,
        wait: options.wait === true,
        primaryLanguage: options.primaryLanguage,
        allowUnapprovedSources: options.allowUnapprovedSources,
        referenceMode
      }
    });
  }
);
const jobs = program.command("job").description("Check the status of a translation job").argument("<jobId>", "Job id returned by translate").option(
  "--processes",
  "Include individual process IDs, statuses, and timestamps"
).option("--wait", "Block and poll until the job finishes").option("--timeout <seconds>", "Max wait time when polling", "300").addHelpText(
  "after",
  "\nExamples:\n  babli job job_123             # check status once\n  babli job job_123 --wait      # poll until finished\n  babli job job_123 --json      # JSON output for agents"
).action(
  async (jobId, options) => {
    const timeout = parseInt(options.timeout, 10);
    if (Number.isNaN(timeout) || timeout <= 0) {
      throw new Error(`Invalid --timeout value: "${options.timeout}"`);
    }
    await run({
      action: "job",
      options: {
        jobId,
        timeout,
        wait: options.wait === true,
        processes: options.processes === true
      }
    });
  }
);
withGlobalOptions(jobs.command("list")).description("List recent translation jobs in the configured project").option("--limit <count>", "Jobs per page (1\u2013100, default 20)").option("--offset <count>", "Start at this offset (default 0)").option("--processes", "Include the individual processes in each job").action(async (options, command) => {
  await run({
    action: "job-list",
    options: {
      ...jobHistoryPage.parse(options),
      processes: command.optsWithGlobals().processes === true
    }
  });
});
const keyCommand = program.command("key").description("Manage remote project keys");
withGlobalOptions(keyCommand.command("list")).description("List remote keys").option("--query <text>", "Filter by key text").option("--include-archived", "Include archived keys").action(async (options) => {
  await run({
    action: "key-list",
    options: {
      includeArchived: options.includeArchived === true,
      query: options.query
    }
  });
});
withGlobalOptions(keyCommand.command("get")).description("Get one remote key").option("--key-id <id>", "Key id").option("--key <name>", "Key name").option("--namespace <namespace>", "Key namespace").option("--include-archived", "Allow archived key lookup").action(
  async (options) => {
    await run({
      action: "key-get",
      options: {
        ...options,
        includeArchived: options.includeArchived === true
      }
    });
  }
);
withGlobalOptions(keyCommand.command("export")).description("Export compact key context for a source language").requiredOption("--language <code>", "Source language code").requiredOption("--output <path>", "Output JSON file").action(async (options) => {
  await run({ action: "key-export", options });
});
withGlobalOptions(keyCommand.command("add")).description("Add one remote key").requiredOption("--key <name>", "Key name").option("--namespace <namespace>", "Key namespace", "").option("--source <text>", "Source metadata", "").option("--description <text>", "Key description").option(
  "--translation <code=value>",
  "Approved translation",
  collectOption,
  []
).action(
  async (options) => {
    await run({ action: "key-add", options });
  }
);
withGlobalOptions(keyCommand.command("update")).description("Update key metadata").option("--key-id <id>", "Key id").option("--key <name>", "Key name").option("--namespace <namespace>", "Namespace for key lookup").option("--new-namespace <namespace>", "New namespace").option("--source <text>", "Source metadata").option("--description <text>", "Key description").option(
  "--file <path>",
  "Validated description draft file (separate from single-key flags)"
).option("--dry-run", "Check a description file without writing changes").action(async (options) => {
  options.dryRun = options.dryRun === true;
  validateKeyUpdateOptions(options);
  await run({ action: "key-update", options });
});
withGlobalOptions(keyCommand.command("rename")).description("Rename keys, namespaces, and source placement").option("--key-id <id>", "Key id").option("--key <name>", "Key name").option("--namespace <namespace>", "Key namespace").option("--to <new-key>", "New key name").option("--file <path>", "Atomic rename manifest; - reads JSON from stdin").option("--dry-run", "Validate the entire manifest without writing").option(
  "--allow-unpushed",
  "Rename even when local files have changes that are not pushed"
).action(async (options) => {
  options.dryRun = options.dryRun === true;
  options.allowUnpushed = options.allowUnpushed === true;
  validateKeyRenameOptions(options);
  await run({ action: "key-rename", options });
});
withGlobalOptions(keyCommand.command("archive")).description("Archive one key").option("--key-id <id>", "Key id").option("--key <name>", "Key name").option("--namespace <namespace>", "Key namespace").action(async (options) => {
  await run({ action: "key-archive", options });
});
withGlobalOptions(keyCommand.command("unarchive")).description("Unarchive one key").option("--key-id <id>", "Key id").option("--key <name>", "Key name").option("--namespace <namespace>", "Key namespace").action(async (options) => {
  await run({ action: "key-unarchive", options });
});
const translationCommand = program.command("translation").description("Manage remote translations");
withGlobalOptions(translationCommand.command("upsert")).description("Create or update one translation").option("--key-id <id>", "Key id").option("--key <name>", "Key name").option("--namespace <namespace>", "Key namespace").requiredOption("--language <code>", "Language code").option("--value <text>", "Translation value").option("--value-file <path>", "Read translation value from a file or -").action(
  async (options) => {
    await run({
      action: "translation-upsert",
      options
    });
  }
);
registerAdministrationCommands(
  program,
  async (input) => run({ action: "administration", input }),
  withGlobalOptions
);
const projectCommand = program.command("project").description("Manage remote project metadata");
withGlobalOptions(projectCommand.command("get")).description("Get remote project metadata").option("--project <id>", "Project id (defaults to babli.json project)").option(
  "--include-inherited",
  "Include company instructions and their precedence"
).action(async (options) => {
  await run({ action: "project-get", options });
});
withGlobalOptions(projectCommand.command("list")).description("List projects across your organizations").option("--organization <id>", "Filter to one organization").action(async (options) => {
  await run({ action: "project-list", options });
});
withGlobalOptions(projectCommand.command("create")).description("Create a new project").requiredOption("--name <name>", "Project name").requiredOption("--organization <id>", "Organization id").option("--type <type>", "Project type: key | document", "key").option("--description <text>", "Project description").option(
  "--languages <codes>",
  "Comma-separated language codes; first is the source"
).action(
  async (options) => {
    await run({ action: "project-create", options });
  }
);
withGlobalOptions(projectCommand.command("update")).description("Update remote project metadata").option("--project <id>", "Project id (defaults to babli.json project)").option("--name <name>", "Project name").option("--description <text>", "Project description").option(
  "--description-file <path>",
  "Read project description from a file or -"
).option("--instructions <text>", "Project translation instructions").option(
  "--instructions-file <path>",
  "Read project instructions from a file or -"
).action(async (options) => {
  await run({ action: "project-update", options });
});
program.command("sync-and-translate").description("Push local changes, translate, and pull results").option(
  "--allow-empty-prune",
  "Allow archiving when no configured local translation files are found"
).option(
  "--prune",
  "Archive server keys absent from local translation files in the selected scope"
).addHelpText("after", `
${agentTranslationGuidance}
`).option(
  "--resolve <strategy>",
  "Resolve push conflicts non-interactively: local | server"
).option(
  "--only-existing",
  "Only translate and pull keys that exist in your local files"
).option(
  "--languages <codes>",
  "Only translate these languages (comma-separated)"
).option(
  "--key <pattern>",
  'Only sync keys matching this glob (repeatable; quote it; "namespace:key")',
  collectOption,
  []
).option(
  "--namespace <pattern>",
  "Only sync keys in namespaces matching this glob (repeatable)",
  collectOption,
  []
).option(
  "--model <model>",
  "Translation model: production | preview",
  "production"
).option(
  "--max-credits <amount>",
  "Maximum combined source-review and translation charge"
).option(
  "--review-sources",
  "Review unapproved sources with AI before translating (recommended)"
).option(
  "--allow-unapproved-sources",
  "Skip source approval and translate; unresolved concerns still block"
).option(
  "--source-review-request-id <uuid>",
  "Recover an interrupted source review by request ID"
).option(
  "--source-review-run <uuid>",
  "Resume a source review without submitting or charging again"
).option(
  "--primary-language <code>",
  "Primary source language to review and translate from"
).option("--timeout <seconds>", "Max wait time when polling", "300").addHelpText(
  "after",
  'Examples:\n  babli sync-and-translate --json --no-interaction # descriptions prepared; waits automatically; inspect follow_up afterward\n  babli sync-and-translate                         # interactive\n  babli sync-and-translate --only-existing         # skip keys not in local files\n  babli sync-and-translate --prune --json          # also archive server-only keys\n  babli sync-and-translate --namespace speech --key "mosquito.*" --max-credits 7.00'
).action(
  async (options) => {
    validateSourceApprovalOptions(options);
    if (options.model !== "production" && options.model !== "preview") {
      throw new Error(`Invalid --model value: "${options.model}"`);
    }
    const timeout = parseInt(options.timeout, 10);
    if (Number.isNaN(timeout) || timeout <= 0) {
      throw new Error(`Invalid --timeout value: "${options.timeout}"`);
    }
    await run({
      action: "sync-and-translate",
      options: {
        reviewSources: options.reviewSources,
        allowUnapprovedSources: options.allowUnapprovedSources,
        sourceReviewRequestId: options.sourceReviewRequestId,
        sourceReviewRun: options.sourceReviewRun,
        primaryLanguage: options.primaryLanguage,
        onlyExisting: options.onlyExisting === true,
        prune: options.prune === true,
        allowEmptyPrune: options.allowEmptyPrune === true,
        keys: options.key,
        namespaces: options.namespace,
        languages: options.languages?.split(",").map((language) => language.trim()).filter(Boolean),
        model: options.model,
        maxCreditUnits: options.maxCredits === void 0 ? void 0 : parseCreditUnits(options.maxCredits),
        timeout
      }
    });
  }
);
registerAgentCommands(
  program,
  async (input) => {
    await run({ action: "agent", input });
  },
  withGlobalOptions
);
registerQualityCommands(
  program,
  async (input) => {
    await run({ action: "quality", input });
  },
  withGlobalOptions
);
const humanReview = program.command("human-review").description("Ask subscribed colleagues to check wording");
withGlobalOptions(humanReview.command("request")).description("Email subscribed reviewers for the selected translations").option(
  "--translation-id <id>",
  "Translation UUID (repeatable)",
  collectOption,
  []
).option(
  "--key <name>",
  "Key or namespace:key (repeatable)",
  collectOption,
  []
).option(
  "--language <code>",
  "Limit --key selection to this language (repeatable)",
  collectOption,
  []
).option("--reason <text>", "Why this review is needed", "").option("--source <code>", "Source language to review against").option("--request-id <uuid>", "Reuse after an uncertain submission").action(
  async (options) => {
    process.exit(
      await humanReviewCommand({
        action: "request",
        options: { ...options, json: getGlobalFlags().json }
      })
    );
  }
);
withGlobalOptions(humanReview.command("status")).description("Show whether invited wording has a later human decision").requiredOption("--invitation <id>", "Invitation id returned by request").action(async (options) => {
  process.exit(
    await humanReviewCommand({
      action: "status",
      invitationId: options.invitation,
      json: options.json
    })
  );
});
program.command("questions").option("--job <id>", "Inspect questions for the exact translation job scope").option(
  "--key <pattern>",
  "Only matching namespaced keys (repeatable)",
  collectOption,
  []
).option(
  "--namespace <pattern>",
  "Only matching namespaces (repeatable)",
  collectOption,
  []
).option("--key-id <id>", "Only this key UUID (repeatable)", collectOption, []).option("--languages <codes>", "Only these languages (comma-separated)").description("Show and answer unanswered translation questions").option(
  "--answers-file <path>",
  "Submit a JSON answers file without prompting (requires a user token)"
).addHelpText(
  "after",
  "\nExamples:\n  babli questions                    # interactive\n  babli questions --json             # JSON output for agents"
).action(
  async (options) => {
    await run({
      action: "questions",
      answersFile: options.answersFile,
      scope: {
        jobId: options.job,
        keys: options.key,
        namespaces: options.namespace,
        ...options.keyId.length ? { keyIds: options.keyId } : {},
        languages: options.languages?.split(",").map((code) => code.trim())
      }
    });
  }
);
program.command("init").description("Initialize a new Babli project").option("--host <host>", "Babli server host URL", defaultHost).action(async (options) => {
  await run({
    action: "init",
    options: { host: options.host }
  });
});
program.description(
  "Babli.ai translation management CLI.\n\nRun without arguments in a terminal for the interactive workflow."
).action(async () => {
  if (process.stdin.isTTY && process.stdout.isTTY && !getGlobalFlags().noInteraction) {
    await run({ action: "workflow" });
  } else {
    program.outputHelp();
    process.exit(1);
  }
});
program.version(buildInfo.versionLabel, "-V, --version");
applyExitOverride(program);
runProgram();
function applyExitOverride(command) {
  command.exitOverride();
  for (const child of command.commands) {
    applyExitOverride(child);
  }
}
async function runProgram() {
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    await handleProgramError(err);
  }
}
function getGlobalFlags() {
  const opts = activeCommand.optsWithGlobals();
  const json = opts.json === true;
  return {
    json,
    noInteraction: opts.interaction === false || json,
    full: opts.full === true,
    resolve: opts.resolve
  };
}
function withGlobalOptions(command) {
  return command.option("--json", "Output results as JSON (stable schema for agents/CI)").option("--no-interaction", "Skip all prompts, use safe defaults").option("--full", "Show all items without truncation");
}
function collectOption(value, previous) {
  return [...previous, value];
}
async function handleProgramError(err) {
  const code = err.code;
  if (code === "commander.helpDisplayed" || code === "commander.help" || code === "commander.version") {
    process.exit(0);
  }
  const error = err instanceof Error ? err : new Error(String(err));
  const isCommanderError = typeof code === "string" && code.startsWith("commander.");
  if (getGlobalFlags().json) {
    const serialized = serializeCliError(error);
    console.info(
      JSON.stringify(
        {
          error: {
            ...serialized,
            message: serialized.message.replace(/^error: /, "")
          },
          status: "error",
          version: 1
        },
        null,
        2
      )
    );
  } else if (!isCommanderError) {
    const serialized = serializeCliError(error);
    console.error(serialized.message);
    if (serialized.hint) console.error(serialized.hint);
  }
  return exitAfterFlush(2);
}
async function run(cliInput) {
  try {
    const result = await runAction(cliInput, getGlobalFlags());
    if (cliInput.action === "status" && (result.needPush || result.needPull)) {
      await exitAfterFlush(1);
    }
    if (result.exitCode !== void 0 && result.exitCode !== 0) {
      await exitAfterFlush(result.exitCode);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("User force closed the prompt")) {
      console.info("Exiting...");
      await exitAfterFlush(0);
    }
    const error = serializeCliError(err);
    if (getGlobalFlags().json) {
      if (err instanceof KeyDescriptionBatchError) {
        console.info(JSON.stringify(err.report, null, 2));
        await exitAfterFlush(2);
      }
      console.info(
        JSON.stringify(
          {
            error,
            status: "error",
            version: 1
          },
          null,
          2
        )
      );
      await exitAfterFlush(2);
    }
    console.error(`${Bold}Oops, something went wrong:${Reset}`);
    if (env.NODE_ENV === "development") {
      console.error(err);
    }
    console.error(FgRed + error.message + Reset);
    if (error.hint) console.error(error.hint);
    await exitAfterFlush(2);
  }
}
function readBuildInfo() {
  const buildInfoUrls = [
    new URL("./build-info.json", import.meta.url),
    new URL("../dist/build-info.json", import.meta.url)
  ];
  for (const url of buildInfoUrls) {
    try {
      return JSON.parse(fsSync.readFileSync(url, "utf8"));
    } catch {
    }
  }
  return {
    isDevBuild: false,
    versionLabel: packageJson.version
  };
}
async function performSync(ctx, cliInput, translationFilesConfig, transforms) {
  const projectInfo = await fetchProjectInfo(
    ctx.host,
    ctx.projectId,
    ctx.accessToken
  );
  const standardConfigs = translationFilesConfig.filter((c) => !c.transform);
  const transformConfigs = translationFilesConfig.filter((c) => c.transform);
  const allFilesByPattern = await gatherLocalFiles(
    translationFilesConfig,
    CliFileApi
  );
  const { getFilePatternOrPath } = analyzeFilePatterns({
    translationFilesConfig: standardConfigs,
    defaultFilePattern: ctx.defaultFilePattern
  });
  const localKeys = await gatherSyncLocalKeys({
    allFilesByPattern,
    keySeparator: projectInfo.keySeparator,
    emptyValueString: ctx.emptyValueString,
    transformConfigs,
    transforms,
    fileAPI: CliFileApi,
    cwd: process.cwd(),
    typescriptGrammarPath: typescriptGrammarPath()
  });
  if (!ctx.flags.json && (cliInput.action === "push" || cliInput.action === "status"))
    warnSkippedArrays(localKeys.warnings);
  const snapshot = await fetchSyncKeys(ctx, cliInput, localKeys);
  const noInteractionPrompt = {
    confirm: async () => true,
    select: async ({ choices }) => choices[0]?.value ?? ""
  };
  const { resolve } = ctx.flags;
  if (resolve !== void 0 && resolve !== "local" && resolve !== "server") {
    throw new Error(`--resolve must be "local" or "server", got "${resolve}"`);
  }
  const resolvedCliInput = cliInput.action === "push" ? { ...cliInput, conflictResolution: resolve } : cliInput;
  return runCli({
    cliInput: resolvedCliInput,
    allFilesByPattern,
    projectInfo,
    allServerKeys: snapshot.keys,
    withheldChanges: "withheldChanges" in snapshot ? snapshot.withheldChanges : void 0,
    localKeys,
    getFilePatternOrPath,
    writeFile,
    removeFile: (file) => fs__default.rm(file, { force: true }),
    pushToServer: makePushToServer(ctx.host, ctx.accessToken),
    appHost: ctx.host,
    translationFilesConfig,
    prompt: ctx.flags.noInteraction ? noInteractionPrompt : { confirm, select },
    exit: () => process.exit(0),
    emptyValueString: ctx.emptyValueString,
    transformConfigs,
    transforms,
    fileAPI: CliFileApi,
    cwd: process.cwd()
  });
}
async function runAction(cliInput, flags) {
  if (cliInput.action === "init") {
    const host2 = cliInput.options?.host ?? defaultHost;
    let accessToken2;
    try {
      accessToken2 = await loadKeyOrTokenFile();
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== "not_logged_in")
        throw error;
      console.info("No authentication found. Logging in automatically...");
      accessToken2 = await performLogin(host2);
    }
    await initProject(host2, accessToken2);
    process.exit(0);
  }
  if (cliInput.action === "logout") {
    await logout();
    console.info("Logged out successfully.");
    process.exit(0);
  }
  const parsed = await loadConfigFile(CliFileApi);
  if (cliInput.action === "login") {
    await performLogin(parsed?.host ?? defaultHost);
    process.exit(0);
  }
  const accessToken = await loadKeyOrTokenFile();
  const host = parsed?.host ?? defaultHost;
  if (!parsed && !(cliInput.action === "project-list" || cliInput.action === "project-create" || cliInput.action === "project-get" || cliInput.action === "project-update" || cliInput.action === "administration"))
    throw configNotFound();
  const server = await pingServer(host, buildInfo.versionLabel);
  const orgCtx = { host, accessToken, flags };
  if (cliInput.action === "project-list") {
    await projectListCommand(orgCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "project-create") {
    await projectCreateCommand(orgCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "administration") {
    const context = { ...orgCtx, projectId: parsed?.projectId };
    if (cliInput.input.kind === "organization")
      await organizationCommand(context, cliInput.input);
    else await glossaryCommand(context, cliInput.input);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "project-get" || cliInput.action === "project-update") {
    await projectMetadataCommand(
      { ...orgCtx, projectId: parsed?.projectId },
      cliInput.action === "project-get" ? "get" : "update",
      cliInput.options
    );
    return { needPush: false, needPull: false };
  }
  if (!parsed) throw configNotFound();
  const { projectId, translationFiles: translationFilesConfig } = parsed;
  const surgicalCtx = {
    host,
    projectId,
    accessToken,
    flags
  };
  if (cliInput.action === "agent") {
    if (!server.capabilities?.includes("agent-work-v1"))
      throw new Error(
        "This server does not support agent work packages. Update the server first."
      );
    const exitCode = await agentCommand(
      surgicalCtx,
      cliInput.input,
      buildInfo.versionLabel
    );
    return { needPush: false, needPull: false, exitCode };
  }
  if (cliInput.action === "quality") {
    if (!server.capabilities?.includes("quality-review-v1"))
      throw new Error(
        "This server does not support CLI linguistic review. Update the server before submitting review work."
      );
    const exitCode = await qualityCommand(surgicalCtx, cliInput.input);
    return { needPush: false, needPull: false, exitCode };
  }
  if (cliInput.action === "job-list") {
    await jobListCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "job") {
    const exitCode = await jobCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false, exitCode };
  }
  if (cliInput.action === "key-list") {
    await keyListCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "key-get") {
    await keyGetCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "key-export") {
    await keyExportCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "key-add") {
    await keyAddCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "key-update") {
    if (cliInput.options.file !== void 0) {
      await keyDescriptionFileCommand(surgicalCtx, {
        file: cliInput.options.file,
        dryRun: cliInput.options.dryRun
      });
    } else {
      await keyUpdateCommand(surgicalCtx, cliInput.options);
    }
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "key-archive") {
    await keyArchiveCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "key-unarchive") {
    await keyUnarchiveCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "translation-upsert") {
    await translationUpsertCommand(surgicalCtx, cliInput.options);
    return { needPush: false, needPull: false };
  }
  const transformConfigs = translationFilesConfig.filter((c) => c.transform);
  const transforms = /* @__PURE__ */ new Map();
  for (const config of transformConfigs) {
    const transform = await loadTransform(
      exists(config.transform, "Transform path must be defined"),
      process.cwd()
    );
    transforms.set(config.path, transform);
  }
  if (cliInput.action === "translate" && cliInput.options.estimate && !cliInput.options.dryRun && server.capabilities?.includes(SCOPED_TRANSLATION_ESTIMATE_CAPABILITY)) {
    const options = cliInput.options;
    const localKeys = [];
    if (!options.keyIds.length && (options.onlyExisting || options.keys.length || options.namespaces.length)) {
      const project = await fetchProjectInfo(host, projectId, accessToken);
      const gathered = await gatherSyncLocalKeys({
        allFilesByPattern: await gatherLocalFiles(
          translationFilesConfig,
          CliFileApi
        ),
        keySeparator: project.keySeparator,
        emptyValueString: parsed.emptyValueString,
        transformConfigs,
        transforms,
        fileAPI: CliFileApi,
        cwd: process.cwd()
      });
      for (const [namespace, keys] of Object.entries(
        gathered.mergedKeysByKeyByNamespace
      ))
        for (const key of Object.values(keys))
          localKeys.push({ key: key.key, namespace });
    }
    const exitCode = await scopedEstimateCommand(surgicalCtx, {
      keys: options.keys,
      namespaces: options.namespaces,
      keyIds: options.keyIds,
      languages: options.languages,
      strategy: options.strategy,
      onlyExisting: options.onlyExisting,
      localKeys,
      emptyValueString: parsed.emptyValueString,
      model: options.model,
      primaryLanguage: options.primaryLanguage,
      referenceMode: options.referenceMode,
      allowUnapprovedSources: options.allowUnapprovedSources
    });
    return { needPush: false, needPull: false, exitCode };
  }
  const syncCtx = {
    host,
    projectId,
    accessToken,
    flags,
    capabilities: server.capabilities ?? [],
    emptyValueString: parsed.emptyValueString,
    defaultFilePattern: parsed.defaultFilePattern
  };
  const doSync = (action) => withMutedInfo(
    flags.json && (action.action === "push" || action.action === "pull"),
    () => performSync(syncCtx, action, translationFilesConfig, transforms)
  );
  if (cliInput.action === "key-rename") {
    if (cliInput.options.file !== void 0) {
      if (!cliInput.options.allowUnpushed) {
        const status = await doSync({ action: "status" });
        assertNoUnpushedChanges(status.status);
      }
      await keyRenameFileCommand(
        surgicalCtx,
        { file: cliInput.options.file, dryRun: cliInput.options.dryRun },
        translationFilesConfig
      );
    } else {
      await keyRenameCommand(surgicalCtx, cliInput.options);
    }
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "workflow" || cliInput.action === "sync-and-translate") {
    const projectInfo = await fetchProjectInfo(host, projectId, accessToken);
    const projectName = projectInfo.name;
    const targetLanguages = getTargetLanguageCodes(projectInfo.languages);
    const workflowKeys = cliInput.action === "sync-and-translate" ? cliInput.options.keys : [];
    const workflowNamespaces = cliInput.action === "sync-and-translate" ? cliInput.options.namespaces : [];
    const statusInput = {
      action: "status",
      keys: workflowKeys,
      namespaces: workflowNamespaces
    };
    const choice = cliInput.action === "workflow" ? await chooseWorkflowAction({
      projectName,
      flags,
      loadSummary: () => loadStartupSummary({
        ...syncCtx,
        projectInfo,
        translationFilesConfig,
        transforms,
        fallback: async () => summarizeSyncStatus((await doSync(statusInput)).status)
      }),
      loadQuestions: () => fetchQuestions(host, projectId, accessToken)
    }) : { choice: "sync-and-translate", needPush: false, needPull: false };
    if (choice.choice === "exit") return choice;
    if (choice.choice === "questions") {
      await questionsCommand({ host, projectId, accessToken, flags });
      return { needPush: false, needPull: false };
    }
    if (choice.choice === "push") {
      await doSync({ action: "push" });
      return { needPush: false, needPull: false };
    }
    const result2 = await doSync(statusInput);
    const workflowSelectedKeys = workflowKeys.length > 0 || workflowNamespaces.length > 0 ? resolveSelectedKeys(
      workflowKeys,
      result2.mergedKeysByKeyByNamespace,
      workflowNamespaces
    ) : void 0;
    const s2tInput = {
      host,
      projectId,
      accessToken,
      flags,
      syncResult: result2,
      targetLanguages,
      sourceLanguages: projectInfo.languages.filter((language) => language.isSource).map((language) => language.code),
      prune: cliInput.action === "sync-and-translate" && cliInput.options.prune,
      emptyValueString: parsed.emptyValueString,
      onlyExisting: cliInput.action === "sync-and-translate" ? cliInput.options.onlyExisting : false,
      keys: workflowKeys,
      namespaces: workflowNamespaces,
      languages: cliInput.action === "sync-and-translate" ? cliInput.options.languages : void 0,
      model: cliInput.action === "sync-and-translate" ? cliInput.options.model : "production",
      maxCreditUnits: cliInput.action === "sync-and-translate" ? cliInput.options.maxCreditUnits : void 0,
      timeout: cliInput.action === "sync-and-translate" ? cliInput.options.timeout : 300,
      ...cliInput.action === "sync-and-translate" ? {
        reviewSources: cliInput.options.reviewSources,
        allowUnapprovedSources: cliInput.options.allowUnapprovedSources,
        sourceReviewRequestId: cliInput.options.sourceReviewRequestId,
        sourceReviewRun: cliInput.options.sourceReviewRun,
        primaryLanguage: cliInput.options.primaryLanguage
      } : {},
      doPush: (keysToRemove) => doSync({
        action: "push",
        keysToRemove,
        allowEmptyPrune: cliInput.action === "sync-and-translate" && cliInput.options.allowEmptyPrune,
        quiet: true,
        keys: workflowKeys,
        namespaces: workflowNamespaces
      }),
      reFetchAndSync: () => doSync({ ...statusInput, selectedKeys: workflowSelectedKeys }),
      doPull: async (options) => {
        await doSync({
          action: "pull",
          options: {
            keys: workflowKeys,
            namespaces: workflowNamespaces,
            selectedKeys: workflowSelectedKeys,
            ...options
          }
        });
      }
    };
    if (choice.choice === "sync-and-translate") {
      const exitCode = await syncAndTranslate(s2tInput);
      return { needPush: false, needPull: false, exitCode };
    }
    if (choice.choice === "pull") {
      await pullFromDashboard({
        flags,
        syncResult: result2,
        doPull: s2tInput.doPull
      });
    } else if (choice.choice === "details") {
      console.info(
        renderStatusHuman(result2.comparison, result2.status, { full: false })
      );
    }
    return { needPush: false, needPull: false };
  }
  if (cliInput.action === "questions") {
    await questionsCommand({
      host,
      projectId,
      accessToken,
      flags,
      answersFile: cliInput.answersFile,
      scope: cliInput.scope
    });
    return { needPush: false, needPull: false };
  }
  const syncCliInput = cliInput.action === "translate" ? {
    action: "status",
    keys: cliInput.options.keys,
    namespaces: cliInput.options.namespaces
  } : cliInput;
  const result = await doSync(syncCliInput);
  if (cliInput.action === "status") {
    const projectInfo = await fetchProjectInfo(host, projectId, accessToken);
    const coverage = computeTranslationCoverage({
      syncResult: result,
      targetLanguages: getTargetLanguageCodes(projectInfo.languages),
      emptyValueString: parsed.emptyValueString,
      keys: cliInput.keys,
      namespaces: cliInput.namespaces
    });
    const filter = {
      keys: cliInput.keys ?? [],
      namespaces: cliInput.namespaces ?? []
    };
    if (flags.json) {
      console.info(
        renderStatusJson(result.status, coverage, filter, result.warnings)
      );
    } else {
      console.info(
        renderStatusHuman(result.comparison, result.status, {
          full: flags.full,
          coverage
        })
      );
    }
  }
  if (cliInput.action === "push") {
    const pushPlan = computePushPlan(result.comparison);
    if (flags.json) {
      console.info(
        renderPushJson(
          pushPlan,
          result.pushFilter,
          cliInput.dryRun === true,
          result.warnings
        )
      );
    } else if (cliInput.dryRun) {
      renderPushPreview(pushPlan);
    }
  }
  if (cliInput.action === "pull" && flags.json) {
    console.info(
      renderPullJson(unwrap(result.pullResult), { full: flags.full })
    );
  }
  if (cliInput.action === "translate") {
    const projectInfo = await fetchProjectInfo(host, projectId, accessToken);
    const targetLanguages = getTargetLanguageCodes(projectInfo.languages);
    const exitCode = await translateCommand({
      host,
      projectId,
      accessToken,
      syncResult: result,
      flags,
      targetLanguages,
      languages: cliInput.options.languages,
      strategy: cliInput.options.strategy,
      onlyExisting: cliInput.options.onlyExisting,
      emptyValueString: parsed.emptyValueString,
      keys: cliInput.options.keys,
      namespaces: cliInput.options.namespaces,
      keyIds: cliInput.options.keyIds,
      model: cliInput.options.model,
      dryRun: cliInput.options.dryRun,
      estimate: cliInput.options.estimate,
      maxCreditUnits: cliInput.options.maxCreditUnits,
      primaryLanguage: cliInput.options.primaryLanguage,
      allowUnapprovedSources: cliInput.options.allowUnapprovedSources,
      referenceMode: cliInput.options.referenceMode,
      timeout: cliInput.options.timeout,
      wait: cliInput.options.wait
    });
    return {
      needPush: result.status.needPush,
      needPull: result.status.needPull,
      exitCode
    };
  }
  return {
    needPush: result.status.needPush,
    needPull: result.status.needPull
  };
}
