import {test} from 'node:test'
import assert from 'node:assert/strict'
import {matchesEtag} from '../src/cache'
test('conditional reads match compressed weak validators and validator lists',()=>{
 assert.ok(matchesEtag('W/"abc"','"abc"'))
 assert.ok(matchesEtag('"old", W/"abc"','"abc"'))
 assert.ok(matchesEtag('*','"abc"'))
 assert.equal(matchesEtag('"different"','"abc"'),false)
 assert.equal(matchesEtag(undefined,'"abc"'),false)
})
