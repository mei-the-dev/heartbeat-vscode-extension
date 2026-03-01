#!/usr/bin/env python3
r"""
Test parallel agent execution with CrewAI.

Run with: e:\heartbeat\crewai-venv\Scripts\python.exe e:\heartbeat\test_parallel_agents.py

Requires: OPENAI_API_KEY or ANTHROPIC_API_KEY in .env or environment.
"""

import asyncio
import os
from pathlib import Path

# Add .env support
env_path = Path(__file__).parent / ".env"
if env_path.exists():
    with open(env_path) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


async def test_parallel_crews():
    """Run two independent crews in parallel using CrewAI's akickoff()."""
    from crewai import Agent, Crew, Task, Process

    # Crew 1: Research agent
    researcher = Agent(
        role="Research Analyst",
        goal="Find 3 key points about a topic",
        backstory="You are a concise analyst.",
    )
    research_task = Task(
        description="List 3 key concepts about 'parallel AI agents'. Be brief.",
        expected_output="3 bullet points",
        agent=researcher,
    )
    crew1 = Crew(agents=[researcher], tasks=[research_task], process=Process.sequential)

    # Crew 2: Writing agent
    writer = Agent(
        role="Technical Writer",
        goal="Summarize information clearly",
        backstory="You write clear summaries.",
    )
    write_task = Task(
        description="Write a 2-sentence summary of 'async programming in Python'.",
        expected_output="Exactly 2 sentences",
        agent=writer,
    )
    crew2 = Crew(agents=[writer], tasks=[write_task], process=Process.sequential)

    print("=" * 60)
    print("CrewAI Parallel Execution Test")
    print("Running 2 crews in parallel via asyncio.gather()...")
    print("=" * 60)

    # True parallel execution (akickoff = native async)
    results = await asyncio.gather(
        crew1.akickoff(inputs={}),
        crew2.akickoff(inputs={}),
    )

    print("\n--- Crew 1 (Research) Output ---")
    print(results[0])
    print("\n--- Crew 2 (Writing) Output ---")
    print(results[1])
    print("\nParallel execution complete!")


def main():
    if not os.getenv("OPENAI_API_KEY") and not os.getenv("ANTHROPIC_API_KEY"):
        print("Set OPENAI_API_KEY or ANTHROPIC_API_KEY in .env or environment")
        print("Create e:\\heartbeat\\.env with: OPENAI_API_KEY=sk-...")
        return 1

    asyncio.run(test_parallel_crews())
    return 0


if __name__ == "__main__":
    exit(main())
