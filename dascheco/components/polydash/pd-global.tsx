'use client'

import Image from 'next/image'
import Link from 'next/link'
import { motion } from 'framer-motion'
import { ArrowRight } from 'lucide-react'

export default function PdGlobal() {
  return (
    <section className="bg-[#0A0A0A]">
      <div className="mx-auto max-w-container px-5 sm:px-8 pb-12 sm:pb-16">
        <div className="relative overflow-hidden rounded-3xl bg-[#111111] border border-white/10">
          <div
            className="absolute inset-0 opacity-70"
            style={{
              background:
                'radial-gradient(60% 80% at 85% 50%, rgba(0,230,118,0.22) 0%, rgba(0,230,118,0) 60%)',
            }}
          />
          <div className="relative grid lg:grid-cols-2 gap-10 items-center p-8 sm:p-14 lg:p-16">
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, ease: 'easeOut' }}
            >
              <h2 className="text-display-sm font-semibold text-white">
                The ecosystem flywheel.
              </h2>
              <p className="mt-5 text-base text-white/60 leading-relaxed max-w-lg">
                More users create more product activity across Polydash. Protocol fees support the
                ecosystem, including buybacks and staking rewards, at the team's discretion, along
                with development and liquidity.
              </p>
              <Link
                href="/about"
                className="mt-8 inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-medium text-sm px-5 py-2.5 rounded-full transition-colors"
              >
                Learn more
                <ArrowRight className="h-4 w-4" />
              </Link>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.7, ease: 'easeOut', delay: 0.1 }}
              className="relative aspect-square w-full max-w-[480px] mx-auto"
            >
              <Image
                src="/polydash-earth.png"
                alt="Global Polydash network visualized as a glowing green wireframe Earth"
                fill
                sizes="(max-width: 1024px) 90vw, 480px"
                className="object-contain"
              />
            </motion.div>
          </div>
        </div>
      </div>
    </section>
  )
}
