# Responses

A route's `respond` is the JSON your app gets back. It's written in the shape you want, and its values read from the steps' answers with `$` references. Anything the upstreams sent that `respond` doesn't mention stays behind.

```yaml
version: 1

upstreams:
  api:
    baseUrl: https://api.example.com

routes:
  - path: /users/:id/card
    steps:
      user:
        upstream: api
        path: "/users/${request.params.id}"
    respond:
      id: $request.params.id
      name: $user.name
      city: $user.address.city
      firstTag: $user.tags[0]
      kind: person
```

If the user API answers with a hundred fields, the app gets five.

## References

| Write | Gives |
|---|---|
| `$user` | The `user` step's whole answer. |
| `$user.address.city` | A field inside it. |
| `$user.tags[0]` | The first item of a list. Items are counted from 0, in square brackets. A plain number after a dot, as in `tags.0`, reads an item too, and also reads a map key named `0`. |
| `$request.params.id`, `$request.query.page` | A value from the app's request. |
| `kind: person` | Text that doesn't start with `$` is sent as written. Numbers, `true`, `false` and `null` are too. |
| `$$5 off` | A string that starts with `$`: `$$` writes one `$`, so this sends `"$5 off"`. It works in keys too. |

A field that's missing is left out of the response, and is `null` inside a list. That's also what happens to a step that failed with `onError: omit`.

`respond` can't read the app's headers or the Worker's variables and secrets, because the response goes back to the app.

## Lists with `$map`

`$map` builds a list with one item for each item in another list. Inside `to`, `$` is the current item:

```yaml
latestPosts:
  $map: $posts
  to:
    id: $.id
    title: $.title
    author: $.author.name
```

`to` can be any shape, or a single value like `$.id` for a list of IDs. `$map`s can go inside each other, with `$` always meaning the innermost item.

## Shaping functions

A map with one of these keys becomes the function's result. The value given to the function can be a reference, or another function.

| Function | Gives |
|---|---|
| `{ $count: $posts }` | How many items the list has. |
| `{ $first: $posts }` | The list's first item. |
| `{ $filter: $posts, where: { draft: false } }` | The items whose fields all equal the values in `where`. A key like `author.verified` reads a field inside each item. |
| `{ $number: $product.price }` | A number, from a number or from text like `"12.50"`. |
| `{ $minor: $product.price }` | Money in whole minor units, such as pence or cents, read from `12.5`, `"12.50"`, `"$1,234.50"` or `"12.50 EUR"`. `places: 3` reads three decimal places, for currencies that have them; it's 2 unless set. The value is read as text, so nothing is lost to rounding. |
| `{ $date: $order.created }` | An ISO 8601 date-time in UTC, from a date-time with an offset or from milliseconds since 1970. |

`$number`, `$minor` and `$date` read text of up to 100 characters, far longer than any amount or date-time. Longer text gives no value, so a huge value from an upstream is never worked through.

Functions can be combined. This counts the unread messages:

```yaml
unread:
  $count:
    $filter: $inbox.messages
    where: { read: false }
```

A function given a value it can't handle, such as `$count` of something that isn't a list, gives no value, so the field is left out.

## Checking `respond`

`validate` checks every reference in `respond`: that each step it names exists, that `$` is only used inside a `$map`, and that each function has the keys it needs. Text read with `parse: text` can be sent whole, as `$step`, but not read into.
