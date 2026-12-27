export const contractNotices = [
  {
    id: 'eligibility',
    title: 'Strict candidate eligibility',
    scope: 'Remote contract',
    sections: [
      { heading: 'Existing vendor bench only', items: [
        'Only candidates already on the submitting vendor’s bench are eligible. Open-market profiles, freshly sourced candidates and candidates moved onto the bench specifically for this requirement are ineligible.',
        'Third-party background verification (BGV) is mandatory.',
      ] },
    ],
  },
  {
    id: 'sourcing',
    title: 'Candidate sourcing instructions – vendor bench candidates only',
    scope: 'Remote contract',
    sections: [
      { heading: 'Remote · Contract C2C', items: [
        'Submit only available candidates on your existing bench with an established employment or vendor association. Open-market profiles, freshly sourced candidates and new bench conversions for this requirement are ineligible.',
      ] },
      { heading: 'Employment and bench verification', items: [
        'Provide Form 16, recent payslips or both as evidence of employment and bench status. Employment and vendor association must be verifiable. Supporting documents may be requested during client screening or BGV.',
      ] },
      { heading: 'Contract duration and engagement', items: [
        'The initial contract is 3–6 months. Extension depends on candidate performance and client requirements. Candidates must be willing to work on a C2C contract through the submitting vendor.',
      ] },
    ],
  },
  {
    id: 'commitment',
    title: 'Candidate commitment, replacement and penalty clause',
    scope: 'Contract',
    sections: [
      { heading: 'Commitment and replacement', items: [
        'Once a submitted candidate is confirmed, the vendor is responsible for their availability and commitment throughout the agreed engagement.',
        'Withdrawal, non-joining, unauthorised replacement or discontinuation without valid justification may result in a penalty under mutually agreed commercial terms.',
        'For a dropout, performance issue or early discontinuation, the vendor must arrange a suitable replacement within the agreed timeline. The replacement must meet the client’s technical, experience and eligibility requirements and receive client approval.',
        'The agreed vendor-client commercial terms govern any penalties and replacement obligations.',
      ] },
      { heading: 'Important', items: [
        'Submit only genuine, verified, currently available bench candidates willing to commit to the engagement. Misrepresenting employment, bench status or availability may result in rejection and further action under the agreed commercial terms.',
      ] },
    ],
  },
] as const;

export type ContractNoticeId = typeof contractNotices[number]['id'];
