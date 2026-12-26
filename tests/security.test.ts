import {test} from 'node:test'
import assert from 'node:assert/strict'
import {authorized} from '../src/security'
test('authentication fails closed and compares the complete credential',async()=>{
 assert.equal(await authorized('Bearer abc','abc'),true)
 assert.equal(await authorized('Bearer ab','abc'),false)
 assert.equal(await authorized(undefined,'abc'),false)
 assert.equal(await authorized('Bearer abc',undefined),false)
})
