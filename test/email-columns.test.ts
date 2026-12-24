import { expect, it } from 'vitest'
import { defaultEmailColumn, emailsIn, findEmailColumns } from '../app/utils/email-columns'

it('preselects the only email column', () => {
  expect(defaultEmailColumn([{ Name: 'Ann', Email: 'ann@x.com' }, { Name: 'Bob', Email: null }])).toBe('Email')
})

it('makes the user choose when several columns hold emails', () => {
  const rows = [
    { Recruiter: 'rec@x.com', Applicant: 'ann@x.com' },
    { Recruiter: 'rec@x.com', Applicant: 'not given' },
  ]
  expect(findEmailColumns(rows)).toEqual(['Recruiter', 'Applicant'])
  expect(defaultEmailColumn(rows)).toBe('')
  expect(emailsIn(rows, 'Applicant')).toEqual(['ann@x.com'])
})

it('normalises addresses so the same person matches across files', () => {
  expect(emailsIn([{ Email: ' Ann@X.com ' }, { Email: null }, {}], 'Email')).toEqual(['ann@x.com'])
})
