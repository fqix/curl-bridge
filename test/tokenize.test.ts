import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenize } from '../src/tokenize.ts'
import { CurlParseError } from '../src/types.ts'
import { bash, createRandom } from './helpers.ts'

const argv = (input: string) => tokenize(input).tokens.map((t) => t.value)

async function bashArgv(args: string): Promise<string[]> {
    return (await bash(`printf '%s\\0' ${args}`)).split('\0').slice(0, -1)
}

test('matches bash', async () => {
    const cases = [
        `a b  c`,
        `a '' "" b`,
        `'it'\\''s'`,
        `"a\\"b\\\\c\\$d\\\`e\\n"`,
        `a\\ b\\'c`,
        `pre'mid'"post"`,
        `a \\\n  b`,
        `"line \\\ncontinued"`,
        `'line\nbreak'`,
        `$'a\\n\\t\\'\\"\\\\\\x41\\101\\q'`,
        `$'\\xe4\\xb8\\xad'`,
        `a#b # comment`,
        `a 2>/dev/null b`,
        `a2>/dev/null b`,
        `a > /dev/null b`,
        `{a: 1}`,
        `a "$" $ b`
    ]
    // bash 3.2, which macOS ships, does not support \u and \U
    const unicode = `$'\\u4e2d\\U0001f600'`
    assert.deepEqual(argv(unicode), ['中😀'])
    if (Number.parseInt(await bash('echo $BASH_VERSION')) >= 5) cases.push(unicode)
    // {a: 1} is not a brace expansion in bash, it only checks that blanks still split
    for (const input of cases.filter((c) => !/[^2]?>/.test(c))) {
        assert.deepEqual(argv(input), await bashArgv(input), input)
    }
    // redirections would swallow the output of printf, so check them separately
    assert.deepEqual(argv(`a 2>/dev/null b`), ['a', 'b'])
    assert.deepEqual(argv(`a2>/dev/null b`), ['a2', 'b'])
    assert.deepEqual(argv(`a >/dev/null 2>&1 b &>x c`), ['a', 'b', 'c'])
})

test('random input matches bash', async () => {
    const random = createRandom(1)
    const pieces = [
        `'`, `"`, `\\`, ' ', 'a', '中', '=', '@', '$\'', '\\\'', '\\"', '\\\\', '\\n', '\\x41', '\n', '#', ':', '\\\n', '%', '!', '\t'
    ]
    const inputs: string[] = []
    while (inputs.length < 400) {
        const text = Array.from({ length: 1 + random(14) }, () => pieces[random(pieces.length)]).join('')
        try {
            const { warnings } = tokenize(`x ${text}`)
            // only single commands are compared; unterminated quotes are covered below
            if (warnings.length === 0 && !/\\$/.test(text)) inputs.push(text)
        } catch (error) {
            assert.ok(error instanceof CurlParseError)
        }
    }
    const script = inputs.map((text) => `printf '%s\\0' x ${text}\nprintf '\\1'`).join('\n')
    const outputs = (await bash(script)).split('\x01')
    inputs.forEach((text, i) => {
        assert.deepEqual(argv(`x ${text}`), outputs[i]!.split('\0').slice(0, -1), JSON.stringify(text))
    })
})

test('expansions are kept as is with a warning', () => {
    const input = `curl "$HOST/a" \${B} $(cat "x y") \`id\``
    const { tokens, warnings } = tokenize(input)
    assert.deepEqual(
        tokens.map((t) => t.value),
        ['curl', '$HOST/a', '${B}', '$(cat "x y")', '`id`']
    )
    assert.deepEqual(
        warnings.map((w) => input.slice(w.start, w.end)),
        ['$HOST', '${B}', '$(cat "x y")', '`id`']
    )
})

test('only the first command is used', () => {
    for (const input of ['curl a | jq .', 'curl a; ls', 'curl a && ls', '\ncurl a\nls']) {
        const { tokens, warnings } = tokenize(input)
        assert.deepEqual(tokens.map((t) => t.value), ['curl', 'a'], input)
        assert.equal(warnings.length, 1, input)
    }
    assert.equal(tokenize('curl a\n').warnings.length, 0)
    assert.match(tokenize('curl http://a/?x=1&y=2').warnings[0]!.message, /must be quoted/)
})

test('line continuation with Windows newlines', () => {
    assert.deepEqual(argv('curl a \\\r\n -H b\r\n'), ['curl', 'a', '-H', 'b'])
})

test('syntax errors carry a position', () => {
    const cases: [string, number][] = [
        [`curl 'abc`, 5],
        [`curl "abc`, 5],
        [`curl $'abc`, 5],
        [`curl $(abc`, 5],
        [`curl \`abc`, 5],
        [`curl a(b)`, 6],
        [`curl $'a\\0b'`, 8],
        [`curl $'\\xff'`, 5]
    ]
    for (const [input, start] of cases) {
        assert.throws(() => tokenize(input), (e) => e instanceof CurlParseError && e.start === start, input)
    }
})

test('here-documents match bash', async () => {
    const random = createRandom(3)
    const env = { A: 'v 1', EMPTY: '' }
    const pieces = ['a', ' ', '\n', '\n', '\t', '"', "'", '\\', '\\\n', '\\$', '\\\\', '\\`', '$A', '${A}', '$EMPTY', '$', '#', 'EOF ', ' EOF', 'EOF']
    // Not among the random pieces, since bash 3.2 garbles it right after an empty variable
    const inputs = ['cat <<EOF\n中 $A 文\nEOF']
    while (inputs.length < 300) {
        const body = Array.from({ length: random(16) }, () => pieces[random(pieces.length)]).join('')
        const start = ['<<EOF', "<<'EOF'", '<<-EOF', '<<-"EOF"', '<< \\EOF'][random(5)]
        const input = `cat ${start}\n${body}\nEOF`
        // Bash joins continued lines before it looks for variables, so $\<newline>A is a variable there
        if (/\$\\\n/.test(body)) continue
        // A backslash at the end of an unquoted body joins the delimiter line and leaves the document open
        try {
            if (tokenize(input, env).warnings.length === 0) inputs.push(input)
        } catch (error) {
            assert.ok(error instanceof CurlParseError) // an unterminated backquote, an error in bash too
        }
    }
    const script = `A='v 1'; EMPTY=\n${inputs.map((input) => `${input}\nprintf '\\1'`).join('\n')}`
    const outputs = (await bash(script)).split('\x01')
    inputs.forEach((input, i) => assert.equal(tokenize(input, env).stdin, outputs[i], JSON.stringify(input)))
})

test('variables match bash when they are set', async () => {
    const env = { A: 'v', B: 'x=y', EMPTY: '', a_1: 'n', PAD: ' a  b ', TWO: '-s -L' }
    const assignments = Object.entries(env).map(([name, value]) => `${name}='${value}'`).join(';')
    for (const input of [`$A`, `"$A/$B"`, `pre\${A}post`, `'$A'`, `\\$A`, `$EMPTY x`, `"$EMPTY" x`, `$a_1-$A`, `"\\$A$A"`, `$TWO x`, `"$TWO" x`, `p$PAD"q"`, `x\${PAD}y`, `$PAD`]) {
        const { tokens, warnings } = tokenize(input, env)
        const expected = (await bash(`${assignments}; printf '%s\\0' ${input}`)).split('\0').slice(0, -1)
        assert.deepEqual(tokens.map((t) => t.value), expected, input)
        assert.deepEqual(warnings, [], input)
    }
})

test('variables that are not set stay as is', () => {
    for (const input of ['$A', '${A}', '$toString', '${A:-x}', '$1', '$(id)']) {
        const { tokens, warnings } = tokenize(input, { A: undefined, x: '1' })
        assert.deepEqual(tokens.map((t) => t.value), [input])
        assert.equal(warnings.length, 1, input)
    }
})

test('positions in a here-document are right after continued lines', () => {
    const input = 'curl a <<EOF\nx\\\ny $A\n\\\n$(id) `b\nEOF'
    assert.throws(() => tokenize(input), (e) => e instanceof CurlParseError && input[e.start] === '`')
    const { stdin, warnings } = tokenize(input.replace(' `b', ''))
    assert.equal(stdin, 'xy $A\n$(id)\n')
    assert.deepEqual(warnings.map((w) => input.slice(w.start, w.end)), ['$A', '$(id)'])
})

test('here-documents next to other shell syntax', () => {
    const after = tokenize(`curl a <<EOF | jq .\nbody\nEOF`)
    assert.equal(after.stdin, 'body\n')
    assert.equal(after.warnings.length, 1)
    assert.equal(tokenize(`curl a <<EOF | \\\n  jq .\nbody\nEOF`).stdin, 'body\n')
    assert.equal(tokenize(`curl a <<EOF | echo \\\\\nbody\nEOF`).stdin, 'body\n')
    assert.equal(tokenize(`curl a <<< $PAD`, { PAD: ' a  b ' }).stdin, ' a  b \n')
    assert.deepEqual(tokenize(`curl a <<EOF\nbody\nEOF\n`).warnings, [])
    assert.equal(tokenize(`curl a <<EOF\nbody\nEOF\nls`).warnings.length, 1)
    assert.equal(tokenize(`curl a <<EOF\r\nbody\r\nEOF\r\n`).stdin, 'body\r\n')
    assert.equal(tokenize(`curl a <<A <<B\n1\nA\n2\nB`).stdin, '2\n')
    assert.equal(tokenize(`curl a 3<<A\n1\nA`).stdin, undefined)
    for (const open of [`curl a <<EOF\nbody`, `curl a <<EOF`]) {
        assert.match(tokenize(open).warnings[0]!.message, /not terminated by EOF/)
    }
    assert.throws(() => tokenize(`curl a <<\n`), /Missing here-document delimiter/)
})
