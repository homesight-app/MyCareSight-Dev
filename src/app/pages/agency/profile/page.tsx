import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import ProfileTabs from '@/components/ProfileTabs'
import {personalProfileView} from '@/lib/personal-profile-view'

export default async function ProfilePage() {
  const session = await getSession()

  if (!session) {
    redirect('/pages/auth/login')
  }

  const profile = session!.profile
  return <ProfileTabs user={session.user} profile={personalProfileView(profile)} />
}
