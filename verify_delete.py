import asyncio
import httpx
import sys

async def verify_delete():
    base_url = "http://localhost:8000"
    
    # 1. Create a session
    async with httpx.AsyncClient(timeout=30.0) as client:
        # Login (if needed, but we might be able to bypass if we use the same setup as verify_multi_agent)
        # Actually, the API requires auth. Let's assume we can use the dev token or just register/login.
        
        # Register/Login
        email = "test_delete@example.com"
        password = "password123"
        
        try:
            await client.post(f"{base_url}/auth/register", json={"email": email, "password": password})
        except:
            pass # Maybe already exists
            
        resp = await client.post(f"{base_url}/auth/login", json={"email": email, "password": password})
        if resp.status_code != 200:
            print(f"Login failed: {resp.text}")
            return
            
        token = resp.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        
        # Create Session
        resp = await client.post(f"{base_url}/api/sessions", json={"title": "Delete Test"}, headers=headers)
        if resp.status_code != 201:
            print(f"Create failed: {resp.text}")
            return
            
        session_id = resp.json()["id"]
        print(f"Created session {session_id}")
        
        # Delete Session
        print(f"Deleting session {session_id}...")
        resp = await client.delete(f"{base_url}/api/sessions/{session_id}", headers=headers)
        
        print(f"Delete response status: {resp.status_code}")
        print(f"Delete response text: '{resp.text}'")
        
        if resp.status_code == 204:
            print("SUCCESS: Backend returned 204 No Content")
            if resp.text == "":
                print("SUCCESS: Response body is empty")
            else:
                print(f"WARNING: Response body is NOT empty: '{resp.text}'")
        else:
            print(f"FAILURE: Backend returned {resp.status_code}")

if __name__ == "__main__":
    asyncio.run(verify_delete())
