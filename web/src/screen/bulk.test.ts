import { describe, expect, it } from 'vitest'
import { planScreens, titleOf } from './bulk'

const f = (path: string) => ({ file: new File(['x'], path.split('/').pop()!), path })

describe('planScreens', () => {
  it('makes a 화면 of each HTML file, with the loose CSS and JS beside it', () => {
    const plan = planScreens([f('조회.html'), f('등록.htm'), f('app.css')])
    expect(plan.map((p) => [p.name, p.files.map((x) => x.path)])).toEqual([
      ['조회', ['조회.html', 'app.css']],
      ['등록', ['등록.htm', 'app.css']],
    ])
  })

  it('makes one 화면 of each folder and each zip, and counts a folder picked whole from inside it', () => {
    const plan = planScreens([f('화면들/a.html'), f('화면들/b/index.html'), f('화면들/b/b.js'), f('화면들/c.zip'), f('화면들/d/notes.txt')])
    expect(plan.map((p) => [p.name, p.files.length])).toEqual([['a', 1], ['c', 1], ['b', 2]])
  })
})

describe('titleOf', () => {
  it('reads the title, entities decoded and spaces collapsed', () => {
    expect(titleOf('<head><title>\n [7643] MY자산 &amp; 조회 </title>')).toBe('[7643] MY자산 & 조회')
    expect(titleOf('<p>no title</p>')).toBeNull()
  })
})
