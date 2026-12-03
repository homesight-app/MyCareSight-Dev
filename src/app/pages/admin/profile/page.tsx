import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import * as q from '@/lib/supabase/query'
import ProfileTabs from '@/components/ProfileTabs'
import {personalProfileView} from '@/lib/personal-profile-view'

export default async function AdminProfilePage() {
  const session = await getSession()

  if (!session) {
    redirect('/pages/auth/login')
  }

  const { data: profile } = await q.getUserProfileFull(session.user.id)

  return <ProfileTabs user={session.user} profile={personalProfileView(profile)} />
}
