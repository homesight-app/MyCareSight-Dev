'use client'
import { Edit, Sparkles } from 'lucide-react'
import Button from '@/components/ui/PrimaryButton'
import type { PatientSkillSelection } from '@/lib/skill-catalog'

const categoryColors: Record<string, string> = {
  'Clinical Care': 'ring-red-500 bg-red-500 text-white',
  'Specialty Conditions': 'ring-blue-500 bg-blue-500 text-white',
  'Physical Support': 'ring-amber-600 bg-amber-600 text-white',
  'Daily Living': 'ring-green-600 bg-green-600 text-white',
  Certifications: 'ring-blue-500 bg-blue-500 text-white',
  Language: 'ring-teal-500 bg-teal-500 text-white',
}
export default function ClientCaregiverCompetencies({
  required,
  preferred,
  onEdit,
}: {
  required: PatientSkillSelection[]
  preferred: PatientSkillSelection[]
  onEdit: () => void
}) {
  return (
    <section
      className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm"
      aria-label="Caregiver competencies"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 p-6">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-blue-50 p-2">
            <Sparkles className="h-5 w-5 text-blue-600" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-gray-900">
              Caregiver Competencies
            </h3>
            <p className="mt-0.5 text-sm text-gray-500">
              Required skills control eligibility; preferred skills improve
              match ranking.
            </p>
          </div>
        </div>
        <Button variant="secondary" type="button" icon={Edit} onClick={onEdit}>
          Edit Competencies
        </Button>
      </div>
      <div className="grid gap-6 p-6 lg:grid-cols-2">
        {(
          [
            {
              key: 'required',
              title: 'Required skills',
              description: 'Every skill is needed for assignment eligibility.',
              values: required,
            },
            {
              key: 'preferred',
              title: 'Preferred skills',
              description:
                'These skills increase ranking without excluding caregivers.',
              values: preferred,
            },
          ] as const
        ).map((group) => (
          <section
            key={group.key}
            aria-label={group.title}
            className="min-h-40 rounded-lg border border-gray-200 p-4"
          >
            <h4 className="text-sm font-semibold text-gray-900">
              {group.title} ({group.values.length})
            </h4>
            <p className="mb-3 text-xs text-gray-500">{group.description}</p>
            {group.values.length ? (
              <div className="space-y-3">
                {Array.from(
                  new Set(group.values.map((skill) => skill.categoryName))
                ).map((category) => (
                  <div key={category}>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
                      {category}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {group.values
                        .filter((skill) => skill.categoryName === category)
                        .map((skill) => (
                          <span
                            key={skill.id}
                            className={`inline-flex rounded-full px-3 py-1.5 text-sm font-medium ring-2 ${categoryColors[category] ?? 'ring-gray-400 bg-gray-400 text-white'}`}
                          >
                            {skill.name}
                          </span>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500">
                No {group.key} skills selected.
              </p>
            )}
          </section>
        ))}
      </div>
    </section>
  )
}
