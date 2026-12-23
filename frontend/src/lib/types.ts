export type Kind = 'choice' | 'multi' | 'scale' | 'rank' | 'words' | 'quiz'
export type ActStatus = 'draft' | 'live' | 'paused' | 'closed'
export type RoomStatus = 'draft' | 'live' | 'ended'
export type Visibility = 'live' | 'after_vote' | 'on_close' | 'never'

export interface User { id: string; email: string; name: string; createdAt: string; guest?: boolean; admin?: boolean }
export interface Option { id: string; label: string }
export interface ActivitySettings {
  anonymous: boolean
  allowChange: boolean
  results: Visibility
  timerSec: number
  maxPicks?: number
  scaleMin?: number
  scaleMax?: number
  minLabel?: string
  maxLabel?: string
  maxWords?: number
  correct?: string[]
  explain?: string
}
export interface Activity {
  id: string
  roomId?: string
  order: number
  kind: Kind
  prompt: string
  description?: string
  options: Option[] | null
  settings: ActivitySettings
  status: ActStatus
  screenHidden: boolean
  hiddenWords?: string[]
  deadline?: string
  remainingSec?: number
  openedAt?: string
  closedAt?: string
  final?: Results
  serverNow?: string
}
export interface OptionResult { id: string; label: string; count: number; pct: number; points?: number; firsts?: number }
export interface Results {
  voters: number
  options?: OptionResult[]
  scale?: { min: number; max: number; average: number; buckets: number[] }
  words?: { word: string; count: number }[]
}
export interface RoomSettings { reactions: boolean; questions: boolean; moderateQuestions: boolean; requireName: boolean; accent: string; publicResults?: boolean }
export interface RoomPublic { id: string; code: string; title: string; status: RoomStatus; settings: RoomSettings; activeActivityId?: string; joined: number; system?: boolean }
export interface HostRoom {
  id: string; hostId: string; title: string; code: string; status: RoomStatus; activeActivityId?: string
  quick?: boolean; blocked?: boolean
  settings: RoomSettings; presenterKey: string; activityCount: number
  stats: { participants: number; votes: number; reactions: number; questions: number; peakOnline: number }
  createdAt: string; updatedAt: string; startedAt?: string; endedAt?: string
}
export interface Payload { choices?: string[]; value?: number; ranking?: string[]; words?: string[] }
export interface Question { id: string; roomId: string; name?: string; text: string; status: 'pending' | 'open' | 'answered' | 'hidden'; upvotes: number; spotlight: boolean; createdAt: string }
export interface Participant { id: string; name?: string }
export interface Snapshot {
  role: 'host' | 'participant' | 'presenter'
  room: RoomPublic
  seq: number
  online: number
  activity: Activity | null
  results: Results | null
  position: number
  total: number
  myVote?: Payload
  questions: Question[]
  myUpvotes?: string[]
  reactions: Record<string, number>
  degraded: boolean
  participant?: Participant
  leaderboard?: Leaderboard
  nickname?: string
}
export interface LeaderEntry { rank: number; name: string; points: number; correct: number; gained: number; moved: number }
export interface Leaderboard { top: LeaderEntry[]; players: number; questions: number; me?: LeaderEntry }
export interface PublicReport {
  title: string; code: string; status: RoomStatus; joined: number; answers: number; date: string
  activities: { activity: Activity; results: Results }[]
}
export interface PulseBucket { t: string; votes: number; reactions: number; joins: number; questions: number }
export interface ActivityReport { activity: Activity; results: Results; participation: number; medianResponseS: number; changed: number }
export interface RoomReport {
  room: HostRoom
  activities: ActivityReport[]
  pulse: PulseBucket[]
  questions: Question[]
  reactions: Record<string, number>
  leaderboard?: Leaderboard
  totals: { joined: number; answers: number; engaged: number; engagementRate: number; avgParticipation: number; durationS: number }
}
export interface Overview {
  rooms: number; liveRooms: number; participants: number; answers: number; reactions: number; questions: number
  calendar: Record<string, number>
  recent: { id: string; title: string; code: string; status: RoomStatus; createdAt: string; participants: number; answers: number }[]
}
export interface Meta { ai: boolean; reactions: string[]; demoCode: string; publicUrl: string; mail: boolean }
export interface ActivityInput { kind: Kind; prompt: string; description?: string; options: Option[]; settings: ActivitySettings }
export interface Suggestion extends ActivityInput { why: string }
