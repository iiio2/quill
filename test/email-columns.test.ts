import { expect, it } from 'vitest'
import { countEmails, defaultEmailColumn, findEmailColumns } from '../app/utils/email-columns'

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
  expect(countEmails(rows, 'Applicant')).toBe(1)
})
