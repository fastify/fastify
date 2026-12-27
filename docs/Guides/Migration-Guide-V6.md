# V6 Migration Guide

This guide is intended to help with migration from Fastify v5 to v6.

## Breaking Changes

### Content schema keys are normalized to their essence media type

Per-content-type schema maps (`schema.body.content` and
`schema.response[code].content`) are now normalized to their lowercase essence
media type (for example `application/json`) when route schemas are compiled.
Keys written with mixed case, media type parameters, or surrounding whitespace,
such as `Application/JSON`, `application/json; charset=utf-8`, or
` application/json `, now match the same media type as `application/json`. The
route schema object itself is left unchanged.

Previously, non-canonical keys never matched the normalized runtime media type:
body validation could be skipped, and response schemas were not applied.
Fastify now rejects keys that can never match, or that resolve to the same media
type as another key, at startup with
[`FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE`](../Reference/Errors.md#fst_err_sch_content_invalid_media_type):

- keys that are not a valid `type/subtype` media type;
- case-equivalent duplicate keys, such as `application/json` and
  `Application/JSON`;
- wildcard keys in `schema.body.content`, such as `*/*` or `application/*`.
  Response `content` maps still support `*/*` as a catch-all.

The `contentType` passed to custom validator and serializer compilers, and the
keys returned by `request.getValidationFunction('body')`, now use the normalized
essence media type instead of the key as written.

To migrate, use canonical lowercase essence media types as content keys, remove
duplicates and body wildcards, and update custom compilers that switch on the
`contentType` value.

```js
// v6
fastify.post('/', {
  schema: {
    body: {
      content: {
        'application/json': { schema: bodySchema }
      }
    },
    response: {
      200: {
        content: {
          'application/json': { schema: responseSchema }
        }
      }
    }
  }
})
```

See [Validation and Serialization](../Reference/Validation-and-Serialization.md)
for details.

### Request schemas set to `undefined` fail at startup

A route schema key for the request (`body`, `querystring` or `query`, `params`,
`headers`) that is present but set to `undefined` now fails when the route is
compiled, with
[`FST_ERR_SCH_VALIDATION_BUILD`](../Reference/Errors.md#fst_err_sch_validation_build).
In v5 it emitted the `FSTWRN001` warning and registered the route without
validating that part of the request, which usually hid a typo or a missing
export. `FSTWRN001` is removed.

To migrate, remove the key, or set it to the schema it should use:

```js
// v5: warns, and the body is not validated
// v6: fastify.ready() rejects with FST_ERR_SCH_VALIDATION_BUILD
fastify.post('/users', {
  schema: { body: schemas.createUser } // undefined: the export is `CreateUser`
}, handler)
```

A `null` schema already failed with the same error.
